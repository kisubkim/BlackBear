// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { render } from 'ink-testing-library';
import { Agent, Conversation, EventDispatcher } from '@blackbear/core';
import { BlackbearError, ErrorCode } from '@blackbear/shared';
import { MockProvider } from '@blackbear/providers';
import type { ChatMessage, MockTurn } from '@blackbear/providers';
import type { LoadedSession, SessionSummary } from '@blackbear/session';
import { ToolRegistry, builtinTools } from '@blackbear/tools';
import {
  AlertCenter,
  App,
  ManualKeySource,
  PromptApprovals,
  PromptQuestions,
  compactCount,
  contextStatus,
  noticeStore,
  textWidth,
} from '@blackbear/tui';
import type {
  ActiveTurn,
  ClipboardPort,
  DiagramPort,
  EffortPort,
  ModelPort,
  NoticePort,
  ConfigPort,
  SandboxPort,
  ServerPort,
  SessionPort,
  TaskPort,
  TaskView,
} from '@blackbear/tui';
import type { ExecRunner } from '@blackbear/tools';
import type { AgentMode } from '@blackbear/policy';
import { policyFrom } from '../../policy/test/helpers.js';

const ESC = '\x1b';
const ENTER = '\r';

// Tests run with FORCE_COLOR, so frames carry ANSI styling; assertions look at plain text.
const SGR = new RegExp(`${ESC}\\[[0-9;]*m`, 'g');
const plain = (s: string): string => s.replace(SGR, '');
const plainFrames = (frames: string[]): string[] => frames.map(plain);
const frame = (app: { lastFrame(): string | undefined }): string => plain(app.lastFrame() ?? '');

class FakeSessions implements SessionPort {
  currentId: string | undefined = undefined;
  started = 0;
  /** More saved sessions, after the main one (newest first). */
  extra: SessionSummary[] = [];
  constructor(private readonly saved: LoadedSession) {}
  list(all = false): SessionSummary[] {
    const every = [this.saved.summary, ...this.extra];
    return all ? every : every.filter((s) => s.sameWorkspace);
  }
  resume(id: string): LoadedSession {
    if (this.saved.summary.id.startsWith(id)) {
      this.currentId = this.saved.summary.id;
      return this.saved;
    }
    const other = this.extra.find((s) => s.id.startsWith(id));
    if (!other) throw new Error(`세션을 찾을 수 없습니다: ${id}`);
    this.currentId = other.id;
    return { summary: other, messages: [{ role: 'user', content: `${other.title} 질문` }] };
  }
  startNew(): void {
    this.started++;
    this.currentId = undefined;
  }
  continued = 0;
  continueInNew(): string | undefined {
    this.continued++;
    const previous = this.currentId;
    this.currentId = 'fedcba987654';
    return previous;
  }
}

function session(id: string, title: string, sameWorkspace: boolean): SessionSummary {
  return {
    id,
    title,
    createdAt: new Date(0),
    updatedAt: new Date(0),
    model: 'mock-echo',
    mode: 'manual',
    messageCount: 4,
    cwdLabel: sameWorkspace ? 'work' : 'other',
    sameWorkspace,
    preview: `${title} 끝`,
  };
}

const SAVED: LoadedSession = {
  summary: {
    id: 'abcdef123456',
    title: '이전 대화',
    createdAt: new Date(0),
    updatedAt: new Date(0),
    model: 'mock-echo',
    mode: 'plan',
    messageCount: 2,
    cwdLabel: 'work',
    sameWorkspace: true,
    preview: '예전 질문의 마지막',
  },
  messages: [
    { role: 'user', content: '예전 질문' },
    { role: 'assistant', content: '예전 답변' },
  ],
};

function setup(
  options: {
    script?: MockTurn[];
    chunkDelayMs?: number;
    initial?: ChatMessage[];
    /** Require approval for read tools and answer through the TUI. */
    askRead?: boolean;
    workspace?: string;
    /** Enable the write tools in this folder, with the given admin write rule and modes. */
    writes?: { root: string; rule?: 'allow' | 'ask'; modes?: AgentMode[] };
    servers?: ServerPort;
    exec?: ExecRunner;
    sandbox?: SandboxPort;
    saveMode?: (mode: AgentMode) => void;
    execute?: 'allow' | 'ask';
    /** Clipboard for Alt+V. */
    clipboard?: ClipboardPort | null;
    efforts?: EffortPort;
    diagram?: DiagramPort;
    /** A search server in the admin policy (ADR 0009); nothing is contacted in these tests. */
    web?: boolean;
    /** Allow ask_user (ADR 0019); true also answers it through the TUI, false gives no port. */
    questions?: boolean;
    /** `/config` backend. */
    config?: ConfigPort;
    /** Allow delegate_tasks (ADR 0024). */
    delegate?: boolean;
    /** Background tasks (ADR 0025). */
    tasks?: TaskPort;
    notice?: NoticePort;
    startNotes?: string[];
  } = {},
) {
  const events = new EventDispatcher();
  const approvals = new PromptApprovals();
  const questions = options.questions ? new PromptQuestions() : undefined;
  const alerts = new AlertCenter();
  const titles: string[] = [];
  const agent = new Agent(new Conversation(), {
    provider: new MockProvider({
      ...(options.script ? { script: options.script } : {}),
      chunkDelayMs: options.chunkDelayMs ?? 0,
    }),
    model: 'mock-echo',
    tools: new ToolRegistry(builtinTools()),
    policy: policyFrom({
      schemaVersion: 3,
      tools: {
        allowed: [
          'current_time',
          'list_dir',
          ...(options.writes ? ['read_file', 'edit_file', 'create_file'] : []),
          ...(options.exec ? ['run_command'] : []),
          ...(options.web ? ['web_search', 'web_fetch'] : []),
          ...(options.questions !== undefined ? ['ask_user'] : []),
          ...(options.delegate ? ['delegate_tasks'] : []),
        ],
      },
      ...(options.web ? { web: { search: { url: 'http://127.0.0.1:9' } } } : {}),
      modes: {
        approval: {
          ...(options.askRead ? { read: 'ask' } : {}),
          write: options.writes?.rule ?? 'ask',
        },
        ...(options.writes?.modes ? { allowed: options.writes.modes } : {}),
      },
      ...(options.exec
        ? { execution: { shell: 'enabled', isolation: ['wsl', 'linux', 'none'] } }
        : {}),
      modelProfiles: { 'mock-echo': { maxMode: 'auto' }, other: {} },
    }),
    ...(options.writes || options.exec ? { mode: 'manual' as const } : {}),
    ...(options.exec ? { exec: options.exec } : {}),
    ...(options.web
      ? {
          web: {
            search: {
              provider: 'searxng' as const,
              url: 'http://127.0.0.1:9',
              engines: [],
              maxResults: 5,
              fallbacks: [],
            },
            fetch: { enabled: true, deny: [], maxBytes: 1000 },
            urls: new Set<string>(),
            addressAllowed: () => false,
            ports: new Set(['']),
            timeoutMs: 100,
            env: {},
          },
        }
      : {}),
    approvals,
    ...(questions ? { questions } : {}),
    events,
    maxIterations: 4,
    turnTimeoutMs: 5_000,
    maxContextChars: 10_000,
    workspaceRoot: options.writes?.root ?? process.cwd(),
    // Research mode needs web search; no tool runs in these tests, so the folder is never made.
    ...(options.web
      ? { researchDir: join(options.writes?.root ?? process.cwd(), 'research') }
      : {}),
  });
  const active: ActiveTurn = { controller: null };
  const keys = new ManualKeySource();
  const sessions = new FakeSessions(SAVED);
  const models: ModelPort = {
    list: () =>
      Promise.resolve([
        { id: 'mock-echo', allowed: true, current: true },
        { id: 'gpt-x', allowed: false },
      ]),
    select: (id) => {
      if (id !== 'other')
        return Promise.resolve({
          ok: false,
          reason: `관리자 정책이 허용하지 않은 모델입니다: ${id}`,
        });
      agent.setModel(id);
      return Promise.resolve({ ok: true });
    },
  };
  const app = render(
    <App
      agent={agent}
      events={events}
      banner={{
        name: 'Blackbear',
        version: '0.0.0',
        tagline: '테스트',
        target: 'mock-echo · Mock',
        hint: '/ 명령',
      }}
      statusRows={() => [
        { label: '모델', value: 'mock-echo' },
        { label: '프로젝트 파일', value: 'BLACKBEAR.md\n작업 상태 없음' },
      ]}
      active={active}
      keys={keys}
      sessions={sessions}
      models={models}
      initialMessages={options.initial ?? []}
      flushMs={5}
      approvals={approvals}
      {...(questions ? { questions } : {})}
      alerts={alerts}
      title={{ set: (t: string) => titles.push(t) }}
      titleFrameMs={20}
      shimmerFrameMs={20}
      {...(options.workspace ? { workspace: options.workspace } : {})}
      {...(options.servers ? { servers: options.servers } : {})}
      {...(options.sandbox ? { sandbox: options.sandbox } : {})}
      {...(options.saveMode ? { saveMode: options.saveMode } : {})}
      {...(options.clipboard !== undefined ? { clipboard: options.clipboard } : {})}
      {...(options.efforts ? { efforts: options.efforts } : {})}
      {...(options.diagram ? { diagram: options.diagram } : {})}
      {...(options.config ? { config: options.config } : {})}
      {...(options.tasks ? { tasks: options.tasks } : {})}
      {...(options.notice ? { notice: options.notice } : {})}
      {...(options.startNotes ? { startNotes: options.startNotes } : {})}
    />,
  );
  const screen = (): string => plainFrames(app.frames).join('\n');
  return { app, active, keys, agent, sessions, screen, alerts, titles };
}

async function waitFor(predicate: () => boolean, timeoutMs = 2_000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error('timeout waiting for condition');
    await new Promise((r) => setTimeout(r, 10));
  }
}

describe('TUI', () => {
  it('starts, accepts typed input and renders the streamed answer', async () => {
    const { app, keys, screen } = setup();
    expect(frame(app)).toContain('Blackbear');
    keys.send('안녕');
    keys.send(ENTER);
    await waitFor(() => screen().includes('(mock) 입력하신 내용: 안녕'));
    app.unmount();
  });

  it('draws the user input on a dark gray background and replies without one', async () => {
    const { app, keys, screen } = setup();
    keys.send('안녕');
    keys.send(ENTER);
    await waitFor(() => screen().includes('(mock) 입력하신 내용: 안녕'));
    const lines = (app.lastFrame() ?? '').split('\n');
    const background = `${ESC}[48;`;
    const input = lines.find(
      (l) => plain(l).trimEnd().endsWith('안녕') && !plain(l).includes('mock'),
    );
    const reply = lines.find((l) => plain(l).includes('(mock) 입력하신 내용'));
    expect(input).toContain(background);
    expect(reply).not.toContain(background);
    app.unmount();
  });

  it('enters multi-line input with Alt+Enter and a trailing backslash', async () => {
    const { app, keys, agent, screen } = setup();
    keys.send('첫 줄');
    keys.send(`${ESC}\r`); // Alt+Enter
    keys.send('둘째 줄\\');
    keys.send(ENTER); // backslash continuation
    keys.send('셋째 줄');
    keys.send(ENTER);
    await waitFor(() => agent.conversation.length >= 2);
    expect(agent.conversation.messages[0]).toEqual({
      role: 'user',
      content: '첫 줄\n둘째 줄\n셋째 줄',
    });
    await waitFor(() => screen().includes('셋째 줄'));
    app.unmount();
  });

  it('pastes multi-line text without submitting it', async () => {
    const { app, keys, agent, screen } = setup();
    keys.send(`${ESC}[200~line one\r\nline two${ESC}[201~`);
    await waitFor(() => screen().includes('line two'));
    expect(agent.conversation.length).toBe(0);
    keys.send(ENTER);
    await waitFor(() => agent.conversation.length >= 2);
    expect(agent.conversation.messages[0]?.content).toBe('line one\nline two');
    app.unmount();
  });

  it('shows a new version at the right end of the line above the input (ADR 0028)', async () => {
    const store = noticeStore();
    const { app } = setup({ notice: store });
    expect(frame(app)).not.toContain('새 버전');
    store.set('새 버전 0.9.0 있음');
    await waitFor(() => frame(app).includes('새 버전 0.9.0 있음'));
    const rows = frame(app).split('\n');
    const row = rows.find((r) => r.includes('새 버전 0.9.0 있음')) ?? '';
    expect(row).toMatch(/^─+ 새 버전 0\.9\.0 있음 ─$/);
    expect(rows[rows.indexOf(row) + 1]?.trim()).toBe('❯');
    app.unmount();
  });

  it('copies the input with Ctrl+C instead of clearing it or quitting', async () => {
    const written: string[] = [];
    const { app, keys } = setup({
      clipboard: {
        read: () => Promise.resolve(null),
        write: (text) => {
          written.push(text);
          return Promise.resolve();
        },
      },
    });
    keys.send('복사할 글');
    keys.send('\x03');
    await waitFor(() => written.length === 1);
    expect(written).toEqual(['복사할 글']);
    // Still in the input: copied, not cleared.
    await waitFor(() => frame(app).includes('입력을 복사했습니다'));
    expect(frame(app)).toContain('❯ 복사할 글');
    keys.send('\x15'); // Ctrl+U
    keys.send('\x03');
    await waitFor(() => frame(app).includes('복사할 글자가 없습니다'));
    app.unmount();
  });

  it('says how to add a skill when there is none (/skill, ADR 0029)', async () => {
    const { app, keys, screen } = setup();
    keys.send('/skill');
    keys.send(ENTER);
    await waitFor(() => screen().includes('쓸 수 있는 스킬이 없습니다'));
    expect(screen()).toContain('~/.blackbear/skills/<이름>/SKILL.md');
    app.unmount();
  });

  it('shows start notes under the banner (no LLM server yet)', () => {
    const { app } = setup({ startNotes: ['LLM 서버가 아직 없습니다. 먼저 /server add'] });
    expect(frame(app)).toContain('먼저 /server add');
    app.unmount();
  });

  it('folds a paste of three lines or more into a marker and sends the whole text', async () => {
    const { app, keys, agent, screen } = setup();
    keys.send('이거 봐 ');
    keys.send(`${ESC}[200~하나\r\n둘\r\n셋\r\n넷${ESC}[201~`);
    await waitFor(() => frame(app).includes('이거 봐 [4줄 입력 #1]'));
    expect(frame(app)).not.toContain('넷');
    keys.send(ENTER);
    await waitFor(() => agent.conversation.length >= 2);
    expect(agent.conversation.messages[0]?.content).toBe('이거 봐 하나\n둘\n셋\n넷');
    // The conversation on screen keeps the short marker.
    expect(screen()).toContain('[4줄 입력 #1]');
    app.unmount();
  });

  it('recalls previous input with the up arrow', async () => {
    const { app, keys, agent } = setup();
    keys.send('반복할 질문');
    keys.send(ENTER);
    await waitFor(() => agent.conversation.length >= 2);
    keys.send(`${ESC}[A`);
    keys.send(ENTER);
    await waitFor(() => agent.conversation.length >= 4);
    expect(agent.conversation.messages[2]).toEqual({ role: 'user', content: '반복할 질문' });
    app.unmount();
  });

  it('renders tool events', async () => {
    const { app, keys, screen } = setup();
    keys.send('지금 시간?');
    keys.send(ENTER);
    await waitFor(() => frame(app).includes('✓ current_time'));
    // The running line is updated in place with the result, not followed by a second line.
    expect(frame(app).match(/[✓✗] current_time/g)).toHaveLength(1);
    expect(screen()).not.toContain('거부');
    app.unmount();
  });

  it('cancels a running turn with Esc and stays usable', async () => {
    const { app, keys, active, screen } = setup({
      script: [{ text: 'a b c d e f g h i j k l m n o p q r s t u v w x y z' }],
      chunkDelayMs: 40,
    });
    keys.send('long');
    keys.send(ENTER);
    await waitFor(() => active.controller !== null);
    keys.send(ESC);
    await waitFor(() => screen().includes('BB_AGENT_CANCELLED'));
    await waitFor(() => active.controller === null);
    keys.send('next');
    keys.send(ENTER);
    await waitFor(() => screen().includes('입력하신 내용: next'));
    app.unmount();
  });

  it('completes slash commands with Tab and lists suggestions', async () => {
    const { app, keys, screen } = setup();
    keys.send('/ses');
    await waitFor(() => screen().includes('저장된 세션 목록'));
    keys.send('\t');
    keys.send(ENTER);
    // Session lists show titles and the last question, not IDs.
    await waitFor(() => screen().includes('마지막 질문: 예전 질문의 마지막'));
    expect(screen()).not.toContain('abcdef12');
    app.unmount();
  });

  it('opens the command popup on "/", selects with arrows and runs with Enter', async () => {
    const { app, keys, agent } = setup();
    keys.send('/');
    await waitFor(() => frame(app).includes('단축키와 명령 목록'));
    // Popup lists commands with descriptions; the first one is selected.
    expect(frame(app)).toContain('› /help');
    expect(frame(app)).toContain('Enter 실행');
    keys.send(`${ESC}[B`); // down → /status
    await waitFor(() => frame(app).includes('› /status'));
    keys.send(`${ESC}[B`); // down → /new
    keys.send(`${ESC}[B`); // down → /model
    keys.send(`${ESC}[B`); // down → /server
    keys.send(`${ESC}[B`); // down → /mode
    await waitFor(() => frame(app).includes('› /mode'));
    keys.send(ENTER);
    // /mode opens its list of modes; nothing was sent to the model.
    await waitFor(() => frame(app).includes('› plan') && frame(app).includes('Enter 선택'));
    expect(agent.conversation.length).toBe(0);
    app.unmount();
  });

  it('completes commands with a required argument instead of running them', async () => {
    const { app, keys } = setup();
    keys.send('/res');
    await waitFor(() => frame(app).includes('› /resume'));
    keys.send(ENTER);
    // The popup closes (text now has a space) and the editor holds "/resume " awaiting the ID.
    await waitFor(() => !frame(app).includes('Enter 실행'));
    expect(frame(app)).toContain('❯ /resume');
    expect(frame(app)).not.toContain('저장된 세션 이어가기'); // popup description gone
    expect(plainFrames(app.frames).join('\n')).not.toContain('세션 ID가 필요합니다');
    app.unmount();
  });

  it('closes the popup with Esc but keeps the text', async () => {
    const { app, keys } = setup();
    keys.send('/he');
    await waitFor(() => frame(app).includes('Enter 실행'));
    keys.send(ESC);
    await waitFor(() => !frame(app).includes('Enter 실행'));
    expect(frame(app)).toContain('❯ /he');
    app.unmount();
  });

  it('separates output and input with a line and pins the input to the bottom', () => {
    const { app } = setup();
    const rows = frame(app).split('\n');
    expect(rows.some((r) => /^─{20,}$/.test(r))).toBe(true);
    // Input, status line and guidance are the last three rows. The input line has no
    // placeholder: a Korean IME draws its composition over it (see EditorView).
    expect(rows.at(-4)?.trim()).toBe('❯');
    expect(rows.at(-2)).toContain('mock-echo');
    expect(rows.at(-1)).toContain('Enter 전송');
    // The activity line is there even when idle.
    expect(rows.at(-6)).toMatch(/^✧ 대기 중 · 누적 작업 0초/);
    app.unmount();
  });

  it('switches models only within the policy', async () => {
    const { app, keys, agent, screen } = setup();
    keys.send('/model gpt-x');
    keys.send(ENTER);
    await waitFor(() => screen().includes('허용하지 않은 모델입니다: gpt-x'));
    expect(agent.model).toBe('mock-echo');
    keys.send('/model other');
    keys.send(ENTER);
    await waitFor(() => agent.model === 'other');
    // "/model" alone opens the selectable list; models the policy forbids are not offered.
    keys.send('/model');
    keys.send(ENTER);
    await waitFor(() => frame(app).includes('Enter 선택'));
    // Only the allowed model is offered (gpt-x is filtered out by the policy).
    expect(frame(app)).toContain('(1/1)');
    app.unmount();
  });

  it('switches modes with /mode and Shift+Tab; /approval is gone', async () => {
    const { app, keys, agent, screen } = setup();
    keys.send('/mode code');
    keys.send(ENTER);
    await waitFor(() => screen().includes('알 수 없는 모드입니다: code'));
    expect(agent.mode).toBe('plan');
    keys.send('/mode auto');
    keys.send(ENTER);
    await waitFor(() => agent.mode === 'auto');
    // Shift+Tab goes round: auto → plan → manual.
    keys.send(`${ESC}[Z`);
    await waitFor(() => agent.mode === 'plan');
    keys.send(`${ESC}[Z`);
    await waitFor(() => agent.mode === 'manual');
    await waitFor(() => screen().includes('모드: 수동 - 읽기 자동'));
    keys.send('/approval');
    keys.send(ENTER);
    await waitFor(() => screen().includes('/approval'));
    expect(agent.mode).toBe('manual');
    app.unmount();
  });

  it('enters research mode with /mode only, in a new conversation (ADR 0021 §8)', async () => {
    const { app, keys, agent, screen } = setup({ web: true });
    keys.send('안녕');
    keys.send(ENTER);
    await waitFor(() => agent.conversation.length > 0 && screen().includes('안녕'));
    keys.send('/mode research');
    keys.send(ENTER);
    await waitFor(() => agent.mode === 'research');
    expect(agent.conversation.length).toBe(0);
    await waitFor(() => screen().includes('자료 조사는 새 대화로 시작합니다'));
    expect(screen()).toContain('조사 폴더:');
    // Shift+Tab does not leave research mode (that would drop the conversation silently).
    keys.send(`${ESC}[Z`);
    await waitFor(() => screen().includes('자료 조사 모드에서는 Shift+Tab을 쓰지 않습니다'));
    expect(agent.mode).toBe('research');
    keys.send('/mode plan');
    keys.send(ENTER);
    await waitFor(() => agent.mode === 'plan');
    // And Shift+Tab never enters it.
    keys.send('/mode auto');
    keys.send(ENTER);
    await waitFor(() => agent.mode === 'auto');
    keys.send(`${ESC}[Z`);
    await waitFor(() => agent.mode === 'plan');
    app.unmount();
  });

  it('describes modes from the policy and saves the start mode with /mode default', async () => {
    const saved: AgentMode[] = [];
    const root = mkdtempSync(join(tmpdir(), 'blackbear-tui-mode-'));
    const { app, keys, agent, screen } = setup({
      writes: { root, rule: 'allow' },
      saveMode: (m) => saved.push(m),
    });
    keys.send('/mode');
    keys.send(ENTER);
    await waitFor(() => frame(app).includes('Enter 선택'));
    keys.send(ESC);
    keys.send('\x15');
    keys.send('/mode default auto-edit');
    keys.send(ENTER);
    await waitFor(() => saved.length === 1);
    expect(saved).toEqual(['auto-edit']);
    expect(agent.mode).toBe('auto-edit');
    await waitFor(() => screen().includes('다음 실행부터 편집 자동 모드로 시작합니다'));
    expect(screen()).toContain('모드: 편집 자동 - 읽기 자동 · 파일 쓰기 자동');
    keys.send('/mode default');
    keys.send(ENTER);
    await waitFor(() => screen().includes('저장할 모드를 지정하세요'));
    app.unmount();
  });

  it('/init and /save send prepared requests, and need file tools', async () => {
    const plain = setup();
    plain.keys.send('/init');
    plain.keys.send(ENTER);
    await waitFor(() => plain.screen().includes('파일을 읽고 쓰는 도구가 필요합니다'));
    plain.app.unmount();

    const root = mkdtempSync(join(tmpdir(), 'blackbear-tui-init-'));
    const { app, keys, agent, screen } = setup({
      writes: { root },
      script: [{ text: '지침을 썼습니다' }, { text: '정리했습니다' }],
    });
    keys.send('/save');
    keys.send(ENTER);
    await waitFor(() => screen().includes('정리할 대화가 없습니다'));
    keys.send('/init');
    keys.send(ENTER);
    await waitFor(() => screen().includes('지침을 썼습니다'));
    // The request is in the conversation; the screen shows only the command.
    expect(agent.conversation.messages[0]?.content).toContain('BLACKBEAR.md를 만들어 주세요');
    expect(screen()).toContain('❯ /init');
    keys.send('/save 로그인은 보류');
    keys.send(ENTER);
    await waitFor(() => screen().includes('정리했습니다'));
    expect(screen()).toMatch(
      /기록할 파일: \.blackbear\/STATUS\.md, \.blackbear\/sessions\/\d{4}-\d\d-\d\d-t\d{6}\.md/,
    );
    const request = agent.conversation.messages.at(-2)?.content ?? '';
    expect(request).toContain('사용자 메모(반영하세요): 로그인은 보류');
    expect(screen()).toContain('❯ /save 로그인은 보류');
    app.unmount();
  });

  it('turns web search on and off with /search and shows a globe while on', async () => {
    const plain = setup();
    plain.keys.send('/search on');
    plain.keys.send(ENTER);
    await waitFor(() => plain.screen().includes('관리자 정책에 웹 검색 서버가 없어'));
    plain.app.unmount();

    const { app, keys, agent, screen } = setup({ web: true });
    const status = (): string => frame(app).split('\n').at(-2) ?? '';
    expect(status()).not.toContain('\u{1F310}');
    keys.send('/search on');
    keys.send(ENTER);
    await waitFor(() => agent.webSearch === 'on');
    await waitFor(() => /^Plan \u{1F310} · mock-echo/u.test(status()));
    await waitFor(() => screen().includes('웹 검색: 켜짐'));
    keys.send('/search off');
    keys.send(ENTER);
    await waitFor(() => agent.webSearch === 'off');
    await waitFor(() => !status().includes('\u{1F310}'));
    app.unmount();
  });

  it('/compact summarizes older turns, shows the sizes and goes on in a new session', async () => {
    const { app, keys, agent, sessions, screen } = setup({
      script: [
        { text: '하나' },
        { text: '둘' },
        { text: '셋' },
        { text: '넷' },
        { text: '## 목표\n- 요약됨' },
      ],
    });
    for (const q of ['질문1', '질문2', '질문3', '질문4']) {
      keys.send(q);
      keys.send(ENTER);
      await waitFor(() => agent.conversation.length === Number(q.at(-1)) * 2);
    }
    keys.send('/compact');
    keys.send(ENTER);
    await waitFor(() => screen().includes('대화를 압축했습니다'));
    expect(screen()).toMatch(/context \d+% \([^)]+\) → \d+% \([^)]+\) · 메시지 8개 → 6개/);
    expect(agent.conversation.messages[0]?.content).toContain('## 목표');
    expect(sessions.continued).toBe(1);
    app.unmount();
  });

  it('warns when the context fills up and keeps the chat when compaction fails', async () => {
    const { app, keys, agent, screen } = setup({
      script: [{ text: 'x'.repeat(8_600) }, { text: '' }],
    });
    keys.send('긴 답');
    keys.send(ENTER);
    await waitFor(() => screen().includes('/compact 로 이전 대화를 요약해 줄이세요'));
    const before = [...agent.conversation.messages];
    keys.send('/compact');
    keys.send(ENTER);
    await waitFor(() => screen().includes('요약할 이전 대화가 없습니다'));
    expect(agent.conversation.messages).toEqual(before);
    app.unmount();
  });

  it('suggests how to carry out a plan after a Plan turn', async () => {
    const { app, keys, screen } = setup({ script: [{ text: '1단계: ...' }] });
    keys.send('계획 세워줘');
    keys.send(ENTER);
    await waitFor(() => screen().includes('계획대로 진행하려면 Shift+Tab 또는 /mode'));
    app.unmount();
  });

  it('resumes a session and shows its transcript', async () => {
    const { app, keys, sessions, screen } = setup();
    keys.send('/resume abcd');
    keys.send(ENTER);
    await waitFor(() => screen().includes('예전 답변'));
    expect(sessions.currentId).toBe('abcdef123456');
    keys.send('/new');
    keys.send(ENTER);
    await waitFor(() => sessions.started === 1);
    app.unmount();
  });

  it('shows a restored conversation at startup', () => {
    const { app } = setup({ initial: SAVED.messages });
    expect(frame(app)).toContain('예전 질문');
    app.unmount();
  });

  it('shows errors for unknown slash commands without calling the model', async () => {
    const { app, keys, agent, screen } = setup();
    keys.send('/nope');
    keys.send(ENTER);
    await waitFor(() => screen().includes('알 수 없는 명령입니다: /nope'));
    expect(agent.conversation.length).toBe(0);
    app.unmount();
  });

  it('queues input typed during a reply and sends it when the reply ends', async () => {
    const { app, keys, agent } = setup({
      script: [{ text: 'a b c d e f g h' }, { text: '두 번째 답' }],
      chunkDelayMs: 30,
    });
    keys.send('첫 질문');
    keys.send(ENTER);
    await waitFor(() => frame(app).includes('Esc 취소'));
    keys.send('두 번째 질문');
    keys.send(ENTER);
    await waitFor(() => frame(app).includes('⏳ 대기 › 두 번째 질문'));
    await waitFor(() => agent.conversation.length >= 4);
    expect(agent.conversation.messages[2]).toEqual({ role: 'user', content: '두 번째 질문' });
    await waitFor(() => !frame(app).includes('⏳ 대기'));
    app.unmount();
  });

  it('answers views and settings during a reply at once, and holds a model change until it ends (ADR 0043)', async () => {
    const { app, keys, agent } = setup({
      script: [{ text: 'a b c d e f g h i j k l' }],
      chunkDelayMs: 40,
    });
    keys.send('첫 질문');
    keys.send(ENTER);
    await waitFor(() => frame(app).includes('Esc 취소'));
    keys.send('/status');
    keys.send(ENTER);
    // Shown while the reply is still being written, not queued.
    await waitFor(() => frame(app).includes('프로젝트 파일'));
    expect(frame(app)).toContain('Esc 취소');
    expect(frame(app)).not.toContain('⏳ 대기');

    keys.send('/model other');
    keys.send(ENTER);
    await waitFor(() => frame(app).includes('지금 응답이 끝나면 모델이 other'));
    expect(agent.model).toBe('mock-echo');
    expect(frame(app)).toContain('mock-echo → other');

    // A command that changes the conversation still waits.
    keys.send('/undo');
    keys.send(ENTER);
    await waitFor(() => frame(app).includes('⏳ 대기 › /undo'));

    await waitFor(() => frame(app).includes('응답이 끝나 바꿨습니다: 모델 other'));
    expect(agent.model).toBe('other');
    app.unmount();
  });

  it('on Esc cancels the reply and returns queued input to the editor', async () => {
    const { app, keys, agent } = setup({
      script: [{ text: 'a b c d e f g h i j k l m n o p' }],
      chunkDelayMs: 40,
    });
    keys.send('첫 질문');
    keys.send(ENTER);
    await waitFor(() => frame(app).includes('Esc 취소'));
    keys.send('기다리던 질문');
    keys.send(ENTER);
    await waitFor(() => frame(app).includes('⏳ 대기'));
    keys.send(ESC);
    await waitFor(() => !frame(app).includes('Esc 취소'));
    expect(frame(app)).not.toContain('⏳ 대기');
    expect(frame(app)).toContain('❯ 기다리던 질문');
    expect(agent.conversation.messages.filter((m) => m.role === 'user')).toHaveLength(1);
    app.unmount();
  });

  it('shows streamed text right below the last output, not pushed up from the input', async () => {
    const { app, keys } = setup({
      script: [{ text: '스트리밍 첫 줄 중간 끝' }],
      chunkDelayMs: 60,
    });
    keys.send('질문');
    keys.send(ENTER);
    await waitFor(() => frame(app).includes('스트리밍'));
    const rows = frame(app).split('\n');
    const streamRow = rows.findIndex((r) => r.includes('스트리밍'));
    const separatorRow = rows.findIndex((r) => /^─{20,}$/.test(r));
    // Blank padding sits between the streamed text and the separator.
    expect(separatorRow - streamRow).toBeGreaterThan(2);
    expect(rows[streamRow + 2]?.trim()).toBe('');
    app.unmount();
  });

  it('pastes a clipboard image with Alt+V and sends it with the message', async () => {
    const reads = [
      { images: [{ mime: 'image/png' as const, data: 'iVBORw0KGgo=' }], files: [], notes: [] },
      null,
      {
        images: [],
        files: [{ path: 'src/app.ts', text: 'export const a = 1;' }],
        notes: ['.env: 민감 파일이라 붙이지 않습니다'],
      },
    ];
    const { app, keys, agent, screen } = setup({
      clipboard: { read: () => Promise.resolve(reads.shift() ?? null) },
    });
    keys.send('이 화면 봐');
    keys.send(`${ESC}v`);
    await waitFor(() => frame(app).includes('이 화면 봐 [이미지 1]'));
    keys.send(`${ESC}v`);
    await waitFor(() => frame(app).includes('클립보드에 이미지나 파일이 없습니다'));
    keys.send(`${ESC}v`);
    await waitFor(() => frame(app).includes('[이미지 1] [파일: src/app.ts]'));
    keys.send(ENTER);
    await waitFor(() =>
      frame(app).includes('입력하신 내용: 이 화면 봐 [이미지 1] [파일: src/app.ts]'),
    );
    // The image went to the model with that turn, and was not kept afterwards.
    const request = (agent.llm as MockProvider).requests[0];
    const sent = request?.messages.find((m) => m.role === 'user');
    expect(sent).toMatchObject({ images: [{ mime: 'image/png', data: 'iVBORw0KGgo=' }] });
    expect(agent.conversation.messages.find((m) => m.role === 'user')).not.toHaveProperty('images');
    // The file goes after the text; the screen showed its size and the refused file.
    expect(sent?.content).toContain('<첨부 파일: src/app.ts>');
    expect(sent?.content).toContain('export const a = 1;');
    expect(frame(app) + screen()).toContain('.env: 민감 파일이라 붙이지 않습니다');
    app.unmount();
  });

  it('copies text dragged with the mouse, again with Ctrl+C, and with /copy', async () => {
    const written: string[] = [];
    const { app, keys, screen } = setup({
      clipboard: {
        read: () => Promise.resolve(null),
        write: (text) => {
          written.push(text);
          return Promise.resolve();
        },
      },
    });
    keys.send('복사 시험');
    keys.send(ENTER);
    await waitFor(() => frame(app).includes('입력하신 내용: 복사 시험'));
    const y = frame(app)
      .split('\n')
      .findIndex((r) => r.includes('입력하신 내용: 복사 시험'));
    // Drag over "입력하신" (after "✦ (mock) ", nine columns) and let go.
    keys.send(`${ESC}[<0;10;${y + 1}M`);
    keys.send(`${ESC}[<32;17;${y + 1}M`);
    keys.send(`${ESC}[<0;17;${y + 1}m`);
    await waitFor(() => frame(app).includes('복사했습니다'));
    expect(written).toEqual(['입력하신']);
    keys.send('\x03');
    await waitFor(() => written.length === 2);
    expect(written[1]).toBe('입력하신');
    // Esc clears the selection; Ctrl+C then no longer copies.
    keys.send(ESC);
    await waitFor(() => !frame(app).includes('복사했습니다'));
    keys.send('/copy 1');
    keys.send(ENTER);
    await waitFor(() => (frame(app) + screen()).includes('클립보드에 복사했습니다'));
    expect(written.at(-1)).toBe('(mock) 입력하신 내용: 복사 시험');
    app.unmount();
  });

  it('says Alt+V is not supported without a clipboard', async () => {
    const { app, keys } = setup({ clipboard: null });
    keys.send(`${ESC}v`);
    await waitFor(() => frame(app).includes('지원하지 않습니다'));
    app.unmount();
  });

  it('lists saved sessions to pick from after "/resume "', async () => {
    const { app, keys, sessions, screen } = setup();
    keys.send('/resume ');
    await waitFor(() => frame(app).includes('Ctrl+R 전체'));
    expect(frame(app)).not.toContain('abcdef12');
    expect(frame(app)).toContain('이전 대화');
    expect(frame(app)).toContain('Enter 선택');
    keys.send(ENTER);
    await waitFor(() => sessions.currentId === 'abcdef123456');
    await waitFor(() => screen().includes('예전 답변'));
    app.unmount();
  });

  it('keeps the "/resume " list to the two latest sessions of this folder, one row each', async () => {
    const { app, keys, sessions } = setup();
    sessions.extra = [
      session('111111aaaaaa', '둘째 대화', true),
      session('222222bbbbbb', '셋째 대화', true),
      session('333333cccccc', '다른 폴더 대화', false),
    ];
    keys.send('/resume ');
    await waitFor(() => frame(app).includes('(1/2)'));
    expect(frame(app)).toContain('이전 대화');
    expect(frame(app)).toContain('둘째 대화');
    expect(frame(app)).not.toContain('셋째 대화');
    expect(frame(app)).not.toContain('다른 폴더 대화');
    expect(frame(app)).not.toContain('마지막 질문');
    app.unmount();
  });

  it('opens every session over the conversation area with Ctrl+R, filters and resumes', async () => {
    const { app, keys, sessions } = setup();
    sessions.extra = [
      session('111111aaaaaa', '둘째 대화', true),
      session('333333cccccc', '다른 폴더 대화', false),
    ];
    keys.send('/resume ');
    await waitFor(() => frame(app).includes('Ctrl+R 전체'));
    keys.send('\x12'); // Ctrl+R
    await waitFor(() => frame(app).includes('이어갈 세션 · 3/3개'));
    const rows = frame(app).split('\n');
    // The list starts at the top of the screen and replaces the conversation and activity line.
    expect(rows[0]).toContain('이어갈 세션');
    expect(frame(app)).not.toContain('대기 중');
    expect(frame(app)).toContain('다른 폴더 대화');
    expect(frame(app)).toMatch(/› ★ .*이전 대화/);
    expect(frame(app)).toContain('333333cc · 마지막 질문: 다른 폴더 대화 끝');
    // Typing narrows the list instead of going into the input.
    keys.send('다른');
    await waitFor(() => frame(app).includes('1/3개 · ★ 이 작업 폴더 · 찾기: 다른'));
    expect(frame(app)).not.toContain('둘째 대화');
    // Esc clears the search first, then closes the list.
    keys.send(ESC);
    await waitFor(() => frame(app).includes('3/3개'));
    keys.send(ESC);
    await waitFor(() => frame(app).includes('대기 중'));
    expect(frame(app)).not.toContain('이어갈 세션');
    // Open again, move down twice and resume the session of another folder.
    keys.send('\x12');
    await waitFor(() => frame(app).includes('이어갈 세션'));
    keys.send(`${ESC}[B`);
    keys.send(`${ESC}[B`);
    await waitFor(() => /› {2}.*다른 폴더 대화/.test(frame(app)));
    keys.send(ENTER);
    await waitFor(() => sessions.currentId === '333333cccccc');
    await waitFor(() => frame(app).includes('이전 대화를 이어갑니다: 다른 폴더 대화'));
    app.unmount();
  });

  it('offers modes and models as argument choices', async () => {
    const { app, keys } = setup();
    keys.send('/mode ');
    await waitFor(() => frame(app).includes('Plan - 읽기 자동 · 현재'));
    keys.send('\x15'); // Ctrl+U
    keys.send('/model ');
    await waitFor(() => frame(app).includes('현재 모델'));
    // Models the policy does not allow are not offered.
    expect(frame(app)).not.toContain('gpt-x');
    app.unmount();
  });

  it('prints details with /status and draws the bear banner', async () => {
    const { app, keys, screen } = setup();
    expect(frame(app)).toContain('(_Y_)');
    expect(frame(app)).toContain('Blackbear v0.0.0');
    keys.send('/status');
    keys.send(ENTER);
    await waitFor(() => /모델 +│ mock-echo/.test(screen()));
    // A titled table: rules between rows, multi-line values under the value column.
    expect(screen()).toMatch(/─+┬─+/);
    expect(screen()).toMatch(/─+┼─+/);
    expect(screen()).toMatch(/프로젝트 파일 │ BLACKBEAR\.md\n +│ 작업 상태 없음/);
    app.unmount();
  });

  it('separates the question and the answer with a blank line and prefixes', async () => {
    const { app, keys, screen } = setup();
    keys.send('간격 확인');
    keys.send(ENTER);
    await waitFor(() => screen().includes('입력하신 내용: 간격 확인'));
    const rows = frame(app).split('\n');
    const q = rows.findIndex((r) => r.startsWith('❯ 간격 확인'));
    const a = rows.findIndex((r) => r.startsWith('✦ (mock) 입력하신 내용'));
    expect(q).toBeGreaterThan(0);
    expect(rows[q - 1]?.trim()).toBe(''); // blank line before the question
    expect(a - q).toBe(2); // one blank line between question and answer
    expect(rows[q + 1]?.trim()).toBe('');
    app.unmount();
  });

  it('opens the command list above the separator without moving it', async () => {
    const { app, keys } = setup();
    const separatorRow = (): number =>
      frame(app)
        .split('\n')
        .findIndex((r) => /^─{20,}$/.test(r));
    const before = separatorRow();
    // Idle: a blank row parts the conversation from the activity line.
    let rows = frame(app).split('\n');
    expect(rows[before - 1]).toMatch(/^✧ 대기 중/);
    expect(rows[before - 2]?.trim()).toBe('');
    keys.send('/');
    await waitFor(() => frame(app).includes('Enter 실행'));
    rows = frame(app).split('\n');
    expect(separatorRow()).toBe(before);
    // The list takes the place of the activity line, right above the separator and input.
    expect(frame(app)).not.toContain('대기 중');
    expect(rows[before - 1]).toMatch(/^\s+\/\w+/);
    expect(rows[before + 1]).toContain('❯ /');
    // Once a command is chosen the activity line is back.
    keys.send(ESC);
    await waitFor(() => frame(app).includes('대기 중'));
    app.unmount();
  });

  it('clears the screen for /resume and /new instead of appending below the old chat', async () => {
    const { app, keys, sessions, screen } = setup();
    keys.send('지금 대화');
    keys.send(ENTER);
    await waitFor(() => screen().includes('입력하신 내용: 지금 대화'));
    keys.send('/resume ');
    await waitFor(() => frame(app).includes('Ctrl+R 전체'));
    keys.send(ENTER);
    await waitFor(() => sessions.currentId === 'abcdef123456');
    await waitFor(() => frame(app).includes('이전 대화를 이어갑니다'));
    expect(frame(app)).toContain('예전 답변');
    // (The fake session port does not replace the agent's conversation, so the
    // status line title is left out of this check.)
    expect(frame(app).split('\n').slice(0, -2).join('\n')).not.toContain('지금 대화');
    keys.send('/new');
    keys.send(ENTER);
    await waitFor(() => sessions.started === 1);
    await waitFor(() => !frame(app).includes('예전 답변'));
    app.unmount();
  });

  it('shows mode and model in the status line, without session details', () => {
    const { app } = setup();
    const status = frame(app).split('\n').at(-2) ?? '';
    expect(status).toMatch(/^Plan · mock-echo 기본 · 새 대화 +context 2%$/);
    expect(status).not.toContain('세션');
    app.unmount();
  });

  it('scrolls the conversation with PgUp/wheel and pins the prompt at the top', async () => {
    const long = Array.from({ length: 40 }, (_, i) => `답변 줄 ${i}`).join('\n');
    const { app, keys, screen } = setup({ script: [{ text: long }] });
    keys.send('긴 답변 요청');
    keys.send(ENTER);
    await waitFor(() => screen().includes('답변 줄 39'));
    // Following the end: the prompt has scrolled off and is pinned at the top.
    let rows = frame(app).split('\n');
    expect(rows[0]).toContain('❯ 긴 답변 요청');
    expect(frame(app)).toContain('답변 줄 39');
    // Wheel up and PgUp scroll back; the input and status line stay at the bottom.
    keys.send(`${ESC}[<64;10;10M`);
    keys.send(`${ESC}[5~`);
    await waitFor(() => !frame(app).includes('답변 줄 39'));
    rows = frame(app).split('\n');
    expect(rows.at(-1)).toContain('아래');
    expect(rows.at(-4)?.trim()).toBe('❯');
    // PgDn back to the end.
    for (let i = 0; i < 5; i++) keys.send(`${ESC}[6~`);
    await waitFor(() => frame(app).includes('답변 줄 39'));
    // A click on the pinned prompt scrolls back to where it was asked.
    keys.send(`${ESC}[<0;5;1M`);
    await waitFor(() => !frame(app).includes('답변 줄 39'));
    rows = frame(app).split('\n');
    const asked = rows.findIndex((r) => r.startsWith('❯ 긴 답변 요청'));
    expect(asked).toBeGreaterThan(0);
    expect(rows[asked + 2]).toContain('답변 줄 0'); // the answer follows its blank row
    app.unmount();
  });

  it('runs a popup item clicked with the mouse', async () => {
    const { app, keys, screen } = setup();
    keys.send('/st');
    await waitFor(() => frame(app).includes('› /status'));
    const rows = frame(app).split('\n');
    const y = rows.findIndex((r) => r.includes('/status')) + 1; // 1-based screen row
    keys.send(`${ESC}[<0;5;${y}M`);
    await waitFor(() => /모델 +│ mock-echo/.test(screen()));
    app.unmount();
  });

  it('shows an animated activity line above the input while working', async () => {
    const { app, keys } = setup({
      script: [{ text: 'a b c d e f g h i j k l m n o p' }],
      chunkDelayMs: 40,
    });
    keys.send('질문');
    keys.send(ENTER);
    await waitFor(() => frame(app).includes('Esc 취소'));
    const rows = frame(app).split('\n');
    const activity = rows.findIndex((r) => r.includes('Esc 취소'));
    const separator = rows.findIndex((r) => /^─{20,}$/.test(r));
    expect(separator - activity).toBe(1); // right above the separator and input
    expect(rows[activity]).toMatch(/^[✦✧] /);
    expect(rows[activity]).toMatch(/\d+초/);
    await waitFor(() => !frame(app).includes('Esc 취소'));
    app.unmount();
  });

  it('opens the command list over the conversation without moving it', async () => {
    const { app, keys, agent } = setup();
    for (let i = 1; i <= 6; i++) {
      keys.send(`질문 ${i}`);
      keys.send(ENTER);
      await waitFor(() => agent.conversation.length >= i * 2);
    }
    await waitFor(() => frame(app).includes('입력하신 내용: 질문 6'));
    const before = frame(app).split('\n');
    keys.send('/');
    await waitFor(() => frame(app).includes('› /help'));
    const after = frame(app).split('\n');
    expect(after).toHaveLength(before.length);
    const popupStart = after.findIndex((r) => r.includes('› /help'));
    expect(after.slice(0, popupStart)).toEqual(before.slice(0, popupStart));
    app.unmount();
  });

  it('keeps counting the elapsed time while queued inputs run', async () => {
    const { app, keys, agent } = setup({
      script: [{ text: 'a b c d e f g h i j k l m n o p' }, { text: 'x y z' }],
      chunkDelayMs: 80,
    });
    keys.send('첫 질문');
    keys.send(ENTER);
    await waitFor(() => frame(app).includes('Esc 취소'));
    keys.send('두 번째 질문');
    keys.send(ENTER);
    await waitFor(() => agent.conversation.length >= 3, 5_000);
    // The second turn starts after more than a second of work; the timer does not reset to 0.
    await waitFor(() => /[✦✧] .*누적 작업 [1-9]\d*초/.test(frame(app)), 300);
    await waitFor(() => !frame(app).includes('Esc 취소'), 5_000);
    app.unmount();
  });

  it('pushes the conversation up for a question instead of covering its end', async () => {
    const long = Array.from({ length: 80 }, (_, i) => `줄 ${i + 1}`).join('\n');
    const { app, keys } = setup({
      askRead: true,
      script: [
        { text: long },
        { toolCalls: [{ name: 'list_dir', arguments: { path: 'packages' } }] },
        { text: '끝' },
      ],
    });
    keys.send('길게');
    keys.send(ENTER);
    await waitFor(() => frame(app).includes('줄 80'));
    keys.send('목록');
    keys.send(ENTER);
    await waitFor(() => frame(app).includes('? 도구 실행 승인: list_dir · packages'));
    const rows = frame(app).split('\n');
    const heading = rows.findIndex((r) => r.includes('? 도구 실행 승인'));
    const toolRow = rows.findIndex((r) => r.includes('✓ list_dir packages'));
    // The newest row (the tool call) is still on screen, right above the question.
    expect(toolRow).toBeGreaterThan(-1);
    expect(toolRow).toBeLessThan(heading);
    keys.send('1');
    app.unmount();
  });

  it('asks for approval above the input and runs the tool after "1"', async () => {
    const { app, keys, screen } = setup({
      askRead: true,
      script: [
        { toolCalls: [{ name: 'list_dir', arguments: { path: 'packages' } }] },
        { text: '끝' },
      ],
    });
    keys.send('목록');
    keys.send(ENTER);
    await waitFor(() => frame(app).includes('? 도구 실행 승인: list_dir · packages'));
    const rows = frame(app).split('\n');
    const heading = rows.findIndex((r) => r.includes('? 도구 실행 승인'));
    expect(rows.slice(heading + 1, heading + 4)).toEqual([
      '› 1. 이번만 허용',
      '  2. 이 세션 동안 모든 읽기 허용',
      '  3. 거부 (Esc)',
    ]);
    expect(frame(app)).toContain('승인 기다리는 중: list_dir');
    // Typing does not reach the editor while the question is open.
    keys.send('x');
    expect(frame(app)).not.toContain('› x');
    keys.send('1');
    await waitFor(() => screen().includes('✓ list_dir packages ('));
    expect(frame(app)).not.toContain('? 도구 실행 승인');
    app.unmount();
  });

  it('shows my settings next to the admin policy with /config and changes one', async () => {
    const changes: string[] = [];
    const config: ConfigPort = {
      settings: () => [
        {
          key: 'iterations',
          label: '반복 한도(한 요청에서 모델 호출 수)',
          mine: '8회',
          admin: '20회까지',
          effective: '8회',
          applies: '바로 적용',
          values: '1~20 | default',
        },
      ],
      adminRows: () => [{ label: '도구', value: 'read_file, ask_user' }],
      set: (key, value) => {
        if (value === '99') throw new Error('반복 한도은(는) 1~20 사이의 정수여야 합니다');
        changes.push(`${key}=${value}`);
        return `반복 한도를 ${value}회로 정했습니다`;
      },
      policyText: () => ['[에이전트]', '  최대 반복 횟수: 8'].join('\n'),
      paths: () => ({ user: 'C:/u/config.json', admin: 'C:/ProgramData/Blackbear/policy.json' }),
    };
    const { app, keys, screen } = setup({ config });
    keys.send('/config show');
    keys.send(ENTER);
    await waitFor(() => screen().includes('관리자 정책 (바꿀 수 없음)'));
    expect(screen()).toContain('반복 한도(한 요청에서 모델 호출 수) (iterations)');
    expect(screen()).toContain('내 설정 8회 · 관리자 20회까지');
    expect(screen()).toContain('read_file, ask_user');
    keys.send('/config iterations 12');
    keys.send(ENTER);
    await waitFor(() => screen().includes('반복 한도를 12회로 정했습니다'));
    expect(changes).toEqual(['iterations=12']);
    keys.send('/config iterations 99');
    keys.send(ENTER);
    await waitFor(() => screen().includes('1~20 사이의 정수'));
    keys.send('/config policy');
    keys.send(ENTER);
    await waitFor(() => screen().includes('최대 반복 횟수: 8'));
    app.unmount();
  });

  it('changes my settings in the /config dialog and saves only what changed', async () => {
    const changes: string[] = [];
    const setting = (key: string, label: string, value: string, choices?: string[]) => ({
      key,
      label,
      mine: value || '설정 안 함',
      admin: '제한 없음',
      effective: value || '기본',
      applies: '바로 적용',
      values: '…',
      input: {
        value,
        ...(choices ? { choices: choices.map((c) => ({ value: c, label: c.toUpperCase() })) } : {}),
      },
    });
    const config: ConfigPort = {
      settings: () => [
        setting('iterations', '모델 호출 한도', '8'),
        setting('timeout', '시간 제한', ''),
        setting('mode', '시작 모드', 'manual', ['plan', 'manual', 'auto']),
      ],
      adminRows: () => [],
      set: (key, value) => {
        if (value === '99') throw new Error('1~20 사이의 정수여야 합니다');
        changes.push(`${key}=${value}`);
        return `${key} 저장: ${value}`;
      },
      policyText: () => '',
      paths: () => ({ user: 'C:/u/config.json', admin: 'C:/p/policy.json' }),
    };
    const { app, keys, screen } = setup({ config });
    keys.send('/config');
    keys.send(ENTER);
    await waitFor(() => frame(app).includes('내 설정 파일: C:/u/config.json'));
    expect(frame(app)).toContain('◀ MANUAL ▶');
    // Clear the first field (back to the default), leave the second, move the choice right.
    keys.send('\x15');
    keys.send('\t');
    keys.send('\t');
    keys.send(`${ESC}[C`);
    await waitFor(() => frame(app).includes('◀ AUTO ▶'));
    keys.send('\x13');
    await waitFor(() => screen().includes('mode 저장: auto'));
    expect(changes).toEqual(['iterations=default', 'mode=auto']);

    // A refused value keeps the dialog open with the reason.
    keys.send('/config');
    keys.send(ENTER);
    await waitFor(() => frame(app).includes('내 설정 파일'));
    keys.send('\x15');
    keys.send('99');
    keys.send('\x13');
    await waitFor(() => frame(app).includes('1~20 사이의 정수여야 합니다'));
    keys.send(ESC);
    await waitFor(() => !frame(app).includes('내 설정 파일'));
    app.unmount();
  });

  it('shows how many model calls of the limit a turn has used', async () => {
    const { app, keys, screen } = setup({
      chunkDelayMs: 30,
      script: [
        { text: '보는 중', toolCalls: [{ name: 'current_time', arguments: {} }] },
        { text: '끝났습니다' },
      ],
    });
    keys.send('시간');
    keys.send(ENTER);
    await waitFor(() => screen().includes('끝났습니다'));
    expect(screen()).toMatch(/\[호출 1\/\d+\]/);
    expect(screen()).toMatch(/\[호출 2\/\d+\]/);
    app.unmount();
  });

  it('adds, lists and shows background tasks, and says when one ends (ADR 0025)', async () => {
    const listeners: ((t: TaskView, c: 'added' | 'started' | 'progress' | 'ended') => void)[] = [];
    const tasks: TaskView[] = [];
    const port: TaskPort = {
      maxParallel: 2,
      add: (prompt, mode) => {
        const t: TaskView = {
          id: tasks.length + 1,
          title: prompt,
          mode,
          status: 'running',
          iteration: 0,
          step: '',
          files: 0,
        };
        tasks.push(t);
        return t;
      },
      list: () => tasks,
      get: (id) => tasks.find((t) => t.id === id),
      cancel: () => false,
      diff: () => Promise.resolve({ files: [], conflicts: [], skipped: [] }),
      apply: () => Promise.resolve([]),
      discard: () => Promise.resolve(),
      onChange: (l) => {
        listeners.push(l);
        return () => undefined;
      },
    };
    const { app, keys, screen, alerts } = setup({ tasks: port });
    keys.send('/task add 테스트 실패 원인 정리');
    keys.send(ENTER);
    await waitFor(() => screen().includes('작업 #1을 줄 세웠습니다'));
    expect(tasks[0]).toMatchObject({ title: '테스트 실패 원인 정리', mode: 'plan' });
    keys.send('/task');
    keys.send(ENTER);
    await waitFor(() => screen().includes('백그라운드 작업 (동시 2개)'));
    expect(screen()).toContain('#1 진행 중');
    // It ends: a line and an alert, then its answer with /task show.
    Object.assign(tasks[0] ?? {}, {
      status: 'completed',
      iteration: 3,
      files: 1,
      answer: '원인은 시간대입니다',
      sessionId: 'abcdef123456',
    });
    for (const l of listeners) l(tasks[0] as TaskView, 'ended');
    await waitFor(() => screen().includes('작업 #1 완료'));
    expect(screen()).toContain('파일 1개 변경 · /task show 1');
    expect(alerts.list().some((a) => a.text.includes('작업 #1 완료'))).toBe(true);
    keys.send('/task show 1');
    keys.send(ENTER);
    await waitFor(() => screen().includes('원인은 시간대입니다'));
    expect(screen()).toContain('/resume abcdef12');
    app.unmount();
  });

  it("shows an isolated task's diff and applies it on request (ADR 0026)", async () => {
    const applied: number[] = [];
    const t: TaskView = {
      id: 1,
      title: '버그 고치기',
      mode: 'auto-edit',
      status: 'completed',
      iteration: 4,
      step: '',
      files: 1,
      isolated: true,
      changes: [{ path: 'src/a.ts', kind: 'modified', added: 1, removed: 1 }],
    };
    const port: TaskPort = {
      maxParallel: 2,
      add: () => t,
      list: () => [t],
      get: (id) => (id === 1 ? t : undefined),
      cancel: () => false,
      diff: () =>
        Promise.resolve({
          files: [
            {
              path: 'src/a.ts',
              created: false,
              added: 1,
              removed: 1,
              lines: ['@@ -1 +1 @@', '-const a = 1;', '+const a = 2;'],
            },
          ],
          conflicts: ['src/b.ts'],
          skipped: [],
        }),
      apply: (id) => {
        applied.push(id);
        t.outcome = 'applied';
        return Promise.resolve(['작업 #1: 파일 1개를 작업 폴더에 합쳤습니다']);
      },
      discard: () => Promise.resolve(),
      onChange: () => () => undefined,
    };
    const { app, keys, screen } = setup({ tasks: port });
    keys.send('/task');
    keys.send(ENTER);
    await waitFor(() => screen().includes('복사본 변경 1개 (/task diff 1)'));
    keys.send('/task diff 1');
    keys.send(ENTER);
    await waitFor(() => screen().includes('+const a = 2;'));
    expect(screen()).toContain('수정 src/a.ts (+1 -1)');
    expect(screen()).toContain('충돌: src/b.ts');
    keys.send('/task apply 1');
    keys.send(ENTER);
    await waitFor(() => screen().includes('파일 1개를 작업 폴더에 합쳤습니다'));
    expect(applied).toEqual([1]);
    app.unmount();
  });

  it('says so when the admin turned background tasks off', async () => {
    const off: TaskPort = {
      maxParallel: 0,
      add: () => {
        throw new Error('never');
      },
      list: () => [],
      get: () => undefined,
      cancel: () => false,
      diff: () => Promise.resolve({ files: [], conflicts: [], skipped: [] }),
      apply: () => Promise.resolve([]),
      discard: () => Promise.resolve(),
      onChange: () => () => undefined,
    };
    const { app, keys, screen } = setup({ tasks: off });
    keys.send('/task add 무엇');
    keys.send(ENTER);
    await waitFor(() => screen().includes('agent.tasks.maxParallel'));
    app.unmount();
  });

  it('shows a line per sub-agent of delegate_tasks and how it ended (ADR 0024)', async () => {
    const { app, keys, screen } = setup({
      delegate: true,
      script: [
        {
          toolCalls: [
            {
              name: 'delegate_tasks',
              arguments: { tasks: [{ title: '모듈 조사', instructions: 'packages를 살펴보기' }] },
            },
          ],
        },
        // The sub-agent (one task, so the script order is fixed): a look, then its answer.
        { toolCalls: [{ name: 'list_dir', arguments: { path: '.' } }] },
        { text: '하위 결과' },
        { text: '모두 정리했습니다' },
      ],
    });
    keys.send('조사해');
    keys.send(ENTER);
    await waitFor(() => screen().includes('모두 정리했습니다'));
    expect(screen()).toContain('✓ 1/1 모듈 조사 · 호출 2');
    expect(screen()).toContain('하위 작업 1개 중 1개 완료');
    // The sub-agent's own text stays out of the conversation on screen.
    expect(screen()).not.toContain('하위 결과');
    app.unmount();
  });

  describe('model questions (ask_user, ADR 0019)', () => {
    const asks = (options: string[]): MockTurn => ({
      toolCalls: [{ name: 'ask_user', arguments: { question: '어느 방식으로 할까요?', options } }],
    });

    it('shows the question with its choices and answers with the arrow keys and Enter', async () => {
      const { app, keys, screen, titles } = setup({
        questions: true,
        script: [asks(['파일 나누기', '한 파일에 두기']), { text: '알겠습니다' }],
      });
      keys.send('정리해줘');
      keys.send(ENTER);
      await waitFor(() => frame(app).includes('? 흑곰의 질문'));
      const rows = frame(app).split('\n');
      const heading = rows.findIndex((r) => r.includes('? 흑곰의 질문'));
      expect(rows.slice(heading + 1, heading + 6)).toEqual([
        '  어느 방식으로 할까요?',
        '› 1. 파일 나누기',
        '  2. 한 파일에 두기',
        '  3. 직접 입력…',
        '  0. 답하지 않기 (Esc)',
      ]);
      expect(frame(app)).toContain('질문에 답 기다리는 중');
      await waitFor(() => titles.some((t) => t.includes('답 대기')));
      // Typing does not reach the editor while the choices are open.
      keys.send('x');
      expect(frame(app)).not.toContain('› x');
      keys.send(`${ESC}[B`);
      await waitFor(() => frame(app).includes('› 2. 한 파일에 두기'));
      keys.send(ENTER);
      await waitFor(() => screen().includes('답: 한 파일에 두기'));
      await waitFor(() => frame(app).includes('알겠습니다'));
      expect(frame(app)).not.toContain('? 흑곰의 질문');
      app.unmount();
    });

    it('answers with a number key', async () => {
      const { app, keys, screen } = setup({
        questions: true,
        script: [asks(['A', 'B', 'C']), { text: '끝' }],
      });
      keys.send('골라');
      keys.send(ENTER);
      await waitFor(() => frame(app).includes('? 흑곰의 질문'));
      keys.send('3');
      await waitFor(() => screen().includes('답: C'));
      app.unmount();
    });

    it('takes an answer typed in the editor after "직접 입력", and Esc goes back to the choices', async () => {
      const { app, keys, screen } = setup({
        questions: true,
        script: [asks(['A', 'B']), { text: '끝' }],
      });
      keys.send('골라');
      keys.send(ENTER);
      await waitFor(() => frame(app).includes('? 흑곰의 질문'));
      keys.send('3');
      await waitFor(() => frame(app).includes('질문에 대한 답을 입력'));
      expect(frame(app)).not.toContain('? 흑곰의 질문');
      keys.send(ESC);
      await waitFor(() => frame(app).includes('? 흑곰의 질문'));
      keys.send('3');
      await waitFor(() => frame(app).includes('질문에 대한 답을 입력'));
      keys.send('둘 다 아님');
      keys.send(ENTER);
      await waitFor(() => screen().includes('답: 둘 다 아님'));
      // The typed answer went to the question, not into the queue as a new message.
      await waitFor(() => frame(app).includes('끝'));
      expect(frame(app)).not.toContain('대기 › 둘 다 아님');
      app.unmount();
    });

    it('closes the question with Esc without an answer', async () => {
      const { app, keys, screen } = setup({
        questions: true,
        script: [asks(['A', 'B']), { text: '끝' }],
      });
      keys.send('골라');
      keys.send(ENTER);
      await waitFor(() => frame(app).includes('? 흑곰의 질문'));
      keys.send(ESC);
      await waitFor(() => screen().includes('답하지 않음'));
      app.unmount();
    });

    it('is not offered without the question port', async () => {
      const { app, keys, screen } = setup({
        questions: false,
        script: [asks(['A', 'B']), { text: '끝' }],
      });
      keys.send('골라');
      keys.send(ENTER);
      await waitFor(() => screen().includes('사용자에게 물을 수 없습니다'));
      expect(screen()).not.toContain('? 흑곰의 질문');
      app.unmount();
    });
  });

  it('refuses with Esc and shows why', async () => {
    const { app, keys } = setup({
      askRead: true,
      script: [{ toolCalls: [{ name: 'list_dir', arguments: {} }] }, { text: '끝' }],
    });
    keys.send('목록');
    keys.send(ENTER);
    await waitFor(() => frame(app).includes('? 도구 실행 승인'));
    keys.send(ESC);
    await waitFor(() => frame(app).includes('⛔ list_dir . 거부됨: 사용자가 승인하지 않았습니다'));
    app.unmount();
  });

  it('answers by clicking a choice', async () => {
    const { app, keys } = setup({
      askRead: true,
      script: [{ toolCalls: [{ name: 'list_dir', arguments: {} }] }, { text: '끝' }],
    });
    keys.send('목록');
    keys.send(ENTER);
    await waitFor(() => frame(app).includes('? 도구 실행 승인'));
    const rows = frame(app).split('\n');
    const y = rows.findIndex((r) => r.includes('3. 거부')) + 1;
    keys.send(`${ESC}[<0;5;${y}M`);
    await waitFor(() => frame(app).includes('거부됨: 사용자가 승인하지 않았습니다'));
    app.unmount();
  });

  it('expands and collapses tool details with Ctrl+O', async () => {
    const { app, keys } = setup({
      script: [
        { toolCalls: [{ name: 'list_dir', arguments: { path: 'packages' } }] },
        { text: '끝' },
      ],
    });
    keys.send('목록');
    keys.send(ENTER);
    // Collapsed: the tool line says how many result lines there are and how to see them.
    await waitFor(() => /✓ list_dir packages .*결과 \d+줄 Ctrl\+O로 보기/.test(frame(app)));
    expect(frame(app)).toContain(
      'Ctrl+O 도구 결과 · F2 알림 · Ctrl+R 세션 · 휠/PgUp 스크롤 (펼치기)',
    );
    expect(frame(app)).not.toContain('    tui/');
    keys.send('\x0f');
    await waitFor(() => frame(app).includes('    tui/'));
    expect(frame(app)).toContain('(접기)');
    keys.send('\x0f');
    await waitFor(() => !frame(app).includes('    tui/'));
    app.unmount();
  });

  it('formats answers as Markdown and shows the raw text after /markdown off', async () => {
    const { app, keys } = setup({ script: [{ text: '## 요약\n- **굵은** 항목\n- `코드`' }] });
    keys.send('정리해줘');
    keys.send(ENTER);
    await waitFor(() => frame(app).includes('• 굵은 항목'));
    expect(frame(app)).toContain('✦ 요약');
    expect(frame(app)).not.toContain('**');
    keys.send('/markdown ');
    await waitFor(
      () =>
        frame(app).includes('on · 현재') ||
        frame(app).includes('서식으로 보기 (제목·목록·표·코드) · 현재'),
    );
    keys.send(ESC);
    keys.send('');
    keys.send('/markdown off');
    keys.send(ENTER);
    await waitFor(() => frame(app).includes('- **굵은** 항목'));
    expect(frame(app)).toContain('## 요약');
    // The old name still works.
    keys.send('/raw on');
    keys.send(ENTER);
    await waitFor(() => !frame(app).includes('- **굵은** 항목'));
    app.unmount();
  });

  it('shows folder, conversation title and reasoning level in the status line', async () => {
    const { app, keys, agent } = setup({ workspace: 'D:\\work\\demo-project' });
    let status = frame(app).split('\n').at(-2) ?? '';
    // The context fill level sits at the right end of the line.
    expect(status).toMatch(
      /^Plan · mock-echo 기본 · D:\\work\\demo-project · 새 대화 +context 2%$/,
    );
    keys.send('첫 질문은 이것');
    keys.send(ENTER);
    await waitFor(() => frame(app).includes('입력하신 내용: 첫 질문은 이것'));
    keys.send('/effort high');
    keys.send(ENTER);
    await waitFor(() => agent.reasoningEffort === 'high');
    await waitFor(() => (frame(app).split('\n').at(-2) ?? '').includes('mock-echo high'));
    status = frame(app).split('\n').at(-2) ?? '';
    expect(status).toContain('· 첫 질문은 이것');
    app.unmount();
  });

  it('cuts the folder from the left so its name stays visible', () => {
    const { app } = setup({ workspace: `D:\\${'very-long-folder\\'.repeat(8)}blackbear` });
    const status = frame(app).split('\n').at(-2) ?? '';
    expect(status).toMatch(/· ….*\\blackbear · 새 대화 +context \d+%$/);
    app.unmount();
  });

  it('shows when the last work finished while idle', async () => {
    const { app, keys } = setup();
    const idleRow = (): string =>
      frame(app)
        .split('\n')
        .find((r) => r.startsWith('✧ 대기 중')) ?? '';
    expect(idleRow()).not.toContain('마지막 작업 완료'); // nothing has run yet
    keys.send('질문');
    keys.send(ENTER);
    await waitFor(() => /마지막 작업 완료 \d\d:\d\d:\d\d$/.test(idleRow()));
    expect(idleRow()).toMatch(/^✧ 대기 중 · 누적 작업 \d+초 · 마지막 작업 완료 \d\d:\d\d:\d\d$/);
    app.unmount();
  });

  it('opens and closes the alert list with F2', async () => {
    const { app, keys, alerts } = setup();
    alerts.push('error', '세션 저장 실패');
    keys.send(`${ESC}OQ`);
    await waitFor(() => frame(app).includes('알림 1개 (최근 1개)'));
    keys.send(`${ESC}OQ`);
    await waitFor(() => !frame(app).includes('알림 1개 (최근 1개)'));
    app.unmount();
  });

  it('frames the input with a line above and below', () => {
    const { app } = setup();
    const rows = frame(app).split('\n');
    expect(rows.at(-5)).toMatch(/^─{20,}$/);
    expect(rows.at(-4)?.trim()).toBe('❯');
    expect(rows.at(-3)).toMatch(/^─{20,}$/);
    app.unmount();
  });

  it('sweeps a brighter light over the activity label while working', async () => {
    const { app, keys } = setup({
      script: [{ text: 'a b c d e f g h i j k l m n o p q r s t' }],
      chunkDelayMs: 40,
    });
    keys.send('질문');
    keys.send(ENTER);
    // The bright part (SGR 96, bright cyan) sits at different places over time.
    const lit = new Set<string>();
    const start = Date.now();
    while (lit.size < 3 && Date.now() - start < 2_000) {
      const row = (app.lastFrame() ?? '').split('\n').find((r) => r.includes('Esc 취소')) ?? '';
      const match = new RegExp(`${ESC}\\[96m([^${ESC}]+)`).exec(row);
      if (match?.[1]) lit.add(match[1]);
      await new Promise((r) => setTimeout(r, 15));
    }
    expect(lit.size).toBeGreaterThanOrEqual(3);
    await waitFor(() => !frame(app).includes('Esc 취소'), 3_000);
    // Idle: no light.
    const idle = (app.lastFrame() ?? '').split('\n').find((r) => r.includes('대기 중')) ?? '';
    expect(idle).not.toContain(`${ESC}[96m`);
    app.unmount();
  });

  it('counts unread alerts on the right and lists them with /alerts or a click', async () => {
    const { app, keys, alerts } = setup();
    alerts.push('warn', '정책: 사용자 설정 항목을 무시했습니다');
    await waitFor(() => /⚠ 새 알림 1 {2}context \d+%$/.test(frame(app).split('\n').at(-2) ?? ''));
    keys.send('/alerts');
    keys.send(ENTER);
    await waitFor(() => frame(app).includes('알림 1개 (최근 1개) · Esc 닫기'));
    expect(frame(app)).toMatch(/\d\d:\d\d ⚠ 정책: 사용자 설정 항목을 무시했습니다/);
    // Opening marks them read; the indicator stays as a plain count.
    expect(frame(app).split('\n').at(-2)).toMatch(/ 알림 1 {2}context \d+%$/);
    keys.send(ESC);
    await waitFor(() => !frame(app).includes('Esc 닫기'));
    // Clicking the indicator opens the list again.
    const rows = frame(app).split('\n');
    const y = rows.length - 1; // 1-based row of the status line
    const status = rows.at(-2) ?? '';
    // A click on the context text at the right end does nothing.
    keys.send(`${ESC}[<0;${textWidth(status)};${y}M`);
    await new Promise((r) => setTimeout(r, 50));
    expect(frame(app)).not.toContain('Esc 닫기');
    // A click inside the indicator, just left of it, opens the list.
    const x = textWidth(status.slice(0, status.indexOf('알림 1') + 2));
    keys.send(`${ESC}[<0;${x};${y}M`);
    await waitFor(() => frame(app).includes('Esc 닫기'));
    app.unmount();
  });

  it('turns errors into alerts', async () => {
    const { app, keys } = setup({
      script: [{ error: new BlackbearError(ErrorCode.ProviderServerError, '서버 오류(500)') }],
    });
    keys.send('질문');
    keys.send(ENTER);
    await waitFor(() => (frame(app).split('\n').at(-2) ?? '').includes('⚠ 새 알림 1'));
    app.unmount();
  });

  it('keeps the screen height and the input row after output with blank lines', async () => {
    // The help text has blank lines; each must still take one row, or the cursor
    // (and the IME composition) ends up one row below the input.
    const { app, keys, screen } = setup({ workspace: 'D:\\work\\demo' });
    const height = frame(app).split('\n').length;
    keys.send('?');
    await waitFor(() => screen().includes('/exit'));
    keys.send('가');
    await waitFor(() => frame(app).includes('❯ 가'));
    const rows = frame(app).split('\n');
    expect(rows).toHaveLength(height);
    expect(rows.at(-4)).toContain('❯ 가');
    app.unmount();
  });

  it('shows the shortcuts for "?" on an empty input, and types it otherwise', async () => {
    const { app, keys, screen } = setup();
    keys.send('?');
    await waitFor(() => screen().includes('단축키'));
    expect(frame(app).split('\n').at(-4)?.trim()).toBe('❯');
    keys.send('왜?');
    await waitFor(() => frame(app).includes('❯ 왜?'));
    app.unmount();
  });

  it('animates the terminal title while working and keeps it still when idle', async () => {
    const { app, keys, titles } = setup({
      script: [{ text: 'a b c d e f g h i j k l m n o p' }],
      chunkDelayMs: 30,
    });
    await waitFor(() => titles.includes('✧ Blackbear'));
    keys.send('질문');
    keys.send(ENTER);
    // Several different spinner frames while the answer streams.
    await waitFor(
      () => new Set(titles.filter((t) => /^[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏] Blackbear$/.test(t))).size >= 3,
    );
    await waitFor(() => titles.at(-1) === '✧ Blackbear');
    const settled = titles.length;
    await new Promise((r) => setTimeout(r, 100));
    expect(titles).toHaveLength(settled); // no animation while idle
    app.unmount();
  });

  it('shows a paused title while waiting for approval', async () => {
    const { app, keys, titles } = setup({
      askRead: true,
      script: [{ toolCalls: [{ name: 'list_dir', arguments: {} }] }, { text: '끝' }],
    });
    keys.send('목록');
    keys.send(ENTER);
    await waitFor(() => titles.at(-1) === '⏸ Blackbear · 승인 대기');
    keys.send('3');
    await waitFor(() => titles.at(-1) === '✧ Blackbear');
    app.unmount();
  });

  it('clears input with Ctrl+C before exiting', async () => {
    const { app, keys, screen } = setup();
    keys.send('지울 내용');
    await waitFor(() => screen().includes('지울 내용'));
    keys.send('\x03');
    await waitFor(() => !frame(app).includes('지울 내용'));
    app.unmount();
  });
});

describe('TUI: file changes (Phase 4)', () => {
  function project(content = 'const port = 8080;\n'): string {
    const root = mkdtempSync(join(tmpdir(), 'blackbear-tui-write-'));
    writeFileSync(join(root, 'app.ts'), content);
    return root;
  }
  const editPort = {
    toolCalls: [
      { name: 'edit_file', arguments: { path: 'app.ts', old_string: '8080', new_string: '9090' } },
    ],
  };

  it('asks with a colored diff, applies on "1" and can undo it', async () => {
    const root = project();
    const { app, keys, screen } = setup({ writes: { root }, script: [editPort, { text: '끝' }] });
    keys.send('포트 바꿔');
    keys.send(ENTER);
    await waitFor(() => frame(app).includes('? 파일 수정 승인: app.ts (+1 -1)'));
    const rows = frame(app).split('\n');
    const heading = rows.findIndex((r) => r.includes('? 파일 수정 승인'));
    expect(rows.slice(heading + 1, heading + 7).map((r) => r.trimEnd())).toEqual([
      '  @@ -1,1 +1,1 @@',
      '  -const port = 8080;',
      '  +const port = 9090;',
      '› 1. 이번 변경 적용',
      '  2. 이 세션 동안 모든 파일 쓰기 허용',
      '  3. 거부 (Esc)',
    ]);
    // The rows are colored: red for removed, green for added.
    expect(app.lastFrame()).toContain(`${ESC}[31m-const port = 8080;`);
    expect(app.lastFrame()).toContain(`${ESC}[32m+const port = 9090;`);
    expect(readFileSync(join(root, 'app.ts'), 'utf8')).toContain('8080');
    keys.send('1');
    await waitFor(() => screen().includes('✎ app.ts 수정 (+1 -1)'));
    expect(readFileSync(join(root, 'app.ts'), 'utf8')).toBe('const port = 9090;\n');

    keys.send('/changes');
    keys.send(ENTER);
    await waitFor(() => frame(app).includes('수정  app.ts  +1 -1  (되돌리기 가능)'));
    keys.send('/undo');
    keys.send(ENTER);
    await waitFor(() => frame(app).includes('되돌렸습니다: app.ts'));
    expect(readFileSync(join(root, 'app.ts'), 'utf8')).toBe('const port = 8080;\n');
    app.unmount();
  });

  it('scrolls a long diff inside the question with PgDn', async () => {
    const lines = Array.from({ length: 60 }, (_, i) => `line ${i}`).join('\n');
    const root = project(`${lines}\n`);
    const { app, keys } = setup({
      writes: { root },
      script: [
        {
          toolCalls: [
            {
              name: 'edit_file',
              arguments: { path: 'app.ts', old_string: lines, new_string: lines.toUpperCase() },
            },
          ],
        },
        { text: '끝' },
      ],
    });
    keys.send('대문자로');
    keys.send(ENTER);
    await waitFor(() => frame(app).includes('↕ 1-'));
    const first = frame(app);
    keys.send(`${ESC}[6~`); // PgDn
    await waitFor(() => frame(app) !== first);
    expect(frame(app)).not.toContain('↕ 1-');
    expect(frame(app)).toContain('› 1. 이번 변경 적용');
    keys.send(ESC);
    app.unmount();
  });

  it('switches modes with Shift+Tab when the admin allows them', async () => {
    const root = project();
    const { app, keys, agent, screen } = setup({
      writes: { root, rule: 'allow', modes: ['manual', 'auto-edit'] },
      script: [editPort, { text: '끝' }],
    });
    expect(frame(app).split('\n').at(-2)).toMatch(/^수동 · mock-echo/);
    keys.send(`${ESC}[Z`);
    await waitFor(() => agent.mode === 'auto-edit');
    await waitFor(() => /^편집 자동 · mock-echo/.test(frame(app).split('\n').at(-2) ?? ''));
    // auto-edit: applied without a question, and the transcript says so.
    keys.send('포트 바꿔');
    keys.send(ENTER);
    await waitFor(() => screen().includes('✎ app.ts 수정 (+1 -1) · 자동 적용'));
    expect(screen()).not.toContain('? 파일 수정 승인');
    expect(readFileSync(join(root, 'app.ts'), 'utf8')).toContain('9090');
    // Round to Plan (only Plan, manual and auto-edit allowed).
    keys.send(`${ESC}[Z`);
    await waitFor(() => agent.mode === 'plan');
    app.unmount();
  });

  it('makes control characters in a diff visible instead of sending them to the terminal', async () => {
    const root = project();
    const { app, keys } = setup({
      writes: { root },
      script: [
        {
          toolCalls: [
            {
              name: 'create_file',
              arguments: { path: 'evil.txt', content: `visible${ESC}[2Khidden\n` },
            },
          ],
        },
        { text: '끝' },
      ],
    });
    keys.send('파일 만들어');
    keys.send(ENTER);
    await waitFor(() => frame(app).includes('? 파일 만들기 승인: evil.txt'));
    expect(frame(app)).toContain('+visible�[2Khidden');
    keys.send(ESC);
    app.unmount();
  });
});

describe('context usage in the status line', () => {
  it('formats tokens with the window size and colors by fill level', () => {
    expect(contextStatus({ unit: 'tokens', used: 3412, limit: 16384, droppedMessages: 0 })).toEqual(
      {
        text: 'context 21% (3.4K/16.4K)',
        level: 'ok',
      },
    );
    expect(
      contextStatus({ unit: 'tokens', used: 12000, limit: 16384, droppedMessages: 0 }).level,
    ).toBe('warn');
    expect(contextStatus({ unit: 'tokens', used: 950, limit: 1000, droppedMessages: 2 })).toEqual({
      text: 'context 95% (950/1K)',
      level: 'full',
    });
    // Without a known context window only the share of the character budget is shown.
    expect(
      contextStatus({ unit: 'chars', used: 500, limit: 10_000, droppedMessages: 0 }).text,
    ).toBe('context 5%');
    expect(compactCount(131072)).toBe('131K');
  });

  it('grows as the conversation grows', async () => {
    const { app, keys } = setup();
    const percent = (): number =>
      Number(/context (\d+)%/.exec(frame(app).split('\n').at(-2) ?? '')?.[1] ?? NaN);
    const before = percent();
    keys.send('가'.repeat(2000));
    keys.send(ENTER);
    await waitFor(() => percent() > before);
    app.unmount();
  });
});

describe('TUI: /server', () => {
  function fakeServers() {
    const calls: string[] = [];
    const port: ServerPort = {
      list: () => [
        {
          name: 'gpu',
          server: 'vllm',
          baseUrl: 'http://10.0.0.5:8000/v1',
          model: 'qwen-coder',
          toolCalling: true,
          contextTokens: 32768,
          current: true,
        },
        {
          name: 'old',
          server: 'ollama',
          baseUrl: 'http://10.0.0.9:11434/v1',
          toolCalling: false,
          current: false,
          denied: '허용 목록에 없음',
        },
      ],
      add: (url, options) => {
        calls.push(`add ${url} ${options.name ?? ''}`.trim());
        if (url.includes('denied')) {
          return Promise.reject(new Error('관리자 정책이 허용하지 않은 주소라 등록할 수 없습니다'));
        }
        return Promise.resolve([
          '연결을 저장하고 전환했습니다: lab',
          '  서버 종류: ollama (자동 감지)',
        ]);
      },
      use: (name) => {
        calls.push(`use ${name}`);
        return name === 'old'
          ? Promise.reject(new Error('관리자 정책이 허용하지 않은 주소'))
          : Promise.resolve(`서버를 바꿨습니다: ${name}`);
      },
      remove: (name) => {
        calls.push(`remove ${name}`);
      },
    };
    return { port, calls };
  }

  it('lists saved connections with the current one and policy problems', async () => {
    const { port } = fakeServers();
    const { app, keys } = setup({ servers: port });
    // Like /model, Enter on "/server" opens the saved connections to pick from.
    keys.send('/server');
    keys.send(ENTER);
    await waitFor(() => frame(app).includes('gpu (현재)'));
    expect(frame(app)).toContain('qwen-coder · 도구 O');
    expect(frame(app)).toContain('정책상 사용 불가: 허용 목록에 없음');
    expect(frame(app)).toContain('새 서버 등록 (입력 창에서 주소·모델 등 입력)');
    app.unmount();

    // "/server list" prints the list with usage.
    const second = setup({ servers: port });
    second.keys.send('/server list');
    second.keys.send(ESC);
    second.keys.send(ENTER);
    await waitFor(() => second.screen().includes('저장된 연결'));
    expect(second.screen()).toContain('* gpu');
    expect(second.screen()).toContain('context 32,768');
    second.app.unmount();
  });

  it('adds, switches and removes, and reports refusals', async () => {
    const { port, calls } = fakeServers();
    const { app, keys, screen } = setup({ servers: port });
    keys.send('/server add http://127.0.0.1:11434 lab');
    keys.send(ENTER);
    await waitFor(() => screen().includes('서버 종류: ollama'));
    keys.send('/server gpu');
    keys.send(ENTER);
    await waitFor(() => screen().includes('서버를 바꿨습니다: gpu'));
    keys.send('/server old');
    keys.send(ENTER);
    await waitFor(() => screen().includes('관리자 정책이 허용하지 않은 주소'));
    keys.send('/server remove lab');
    keys.send(ENTER);
    await waitFor(() => calls.includes('remove lab'));
    expect(calls).toEqual(['add http://127.0.0.1:11434 lab', 'use gpu', 'use old', 'remove lab']);
    app.unmount();
  });

  it('registers a server through the dialog: fields, validation, errors inside, result outside', async () => {
    const { port, calls } = fakeServers();
    const { app, keys, screen } = setup({ servers: port });
    keys.send('/server add');
    keys.send(ESC); // close the command list, keep the text
    keys.send(ENTER);
    await waitFor(() => frame(app).includes('새 LLM 서버 등록'));
    expect(frame(app)).toContain('서버 주소 *');
    expect(frame(app)).toContain('API 키 환경 변수');
    // Submitting with the address missing stays in the dialog and says why.
    keys.send('\x13'); // Ctrl+S
    await waitFor(() => frame(app).includes('서버 주소을(를) 입력하세요'));
    keys.send('ftp://x');
    keys.send('\x13');
    await waitFor(() => frame(app).includes('http:// 또는 https://로 시작하는 주소'));
    keys.send('\x15'); // Ctrl+U clears the field
    keys.send('http://127.0.0.1:11434');
    keys.send('\t');
    keys.send('lab');
    keys.send('\t');
    keys.send('\t'); // skip the model
    keys.send('lower_case');
    keys.send('\x13');
    await waitFor(() => frame(app).includes('환경 변수 이름을 넣으세요'));
    keys.send('\x15');
    keys.send('\x13');
    await waitFor(() => screen().includes('서버 종류: ollama'));
    expect(frame(app)).not.toContain('새 LLM 서버 등록');
    expect(calls).toEqual(['add http://127.0.0.1:11434 lab']);
    // Typing in the dialog never reached the input line.
    expect(frame(app)).not.toContain('lower_case');
    app.unmount();
  });

  it('keeps the dialog open with the reason when the server refuses, and Esc closes it', async () => {
    const { port, calls } = fakeServers();
    const { app, keys } = setup({ servers: port });
    keys.send('/server add');
    keys.send(ESC);
    keys.send(ENTER);
    await waitFor(() => frame(app).includes('새 LLM 서버 등록'));
    keys.send('http://denied.example:8000');
    keys.send('\x13');
    await waitFor(() => frame(app).includes('관리자 정책이 허용하지 않은 주소'));
    expect(frame(app)).toContain('새 LLM 서버 등록');
    keys.send(ESC);
    await waitFor(() => !frame(app).includes('새 LLM 서버 등록'));
    expect(calls).toEqual(['add http://denied.example:8000']);
    app.unmount();
  });

  it('offers the saved connections to remove after "/server remove "', async () => {
    const { port, calls } = fakeServers();
    const { app, keys } = setup({ servers: port });
    keys.send('/server ');
    await waitFor(() => frame(app).includes('remove <이름>'));
    // Picking "remove" fills the input and opens the list of connections.
    keys.send('rem');
    await waitFor(() => frame(app).includes('(1/1)'));
    keys.send(ENTER);
    await waitFor(() => frame(app).includes('삭제 ·'));
    expect(frame(app)).toContain('❯ /server remove');
    expect(frame(app)).toContain('gpu (현재)');
    keys.send(ENTER);
    await waitFor(() => calls.includes('remove gpu'));
    app.unmount();
  });

  it('draws Mermaid in the answer and opens it in the browser with /diagram', async () => {
    const opened: string[] = [];
    const { app, keys, screen } = setup({
      script: [{ text: '흐름입니다.\n\n```mermaid\nflowchart LR\n  A[요청] --> B[응답]\n```' }],
      diagram: { open: (source) => (opened.push(source), Promise.resolve('C:/tmp/diagram.html')) },
    });
    keys.send('흐름 그려줘');
    keys.send(ENTER);
    await waitFor(() => frame(app).includes('/diagram 으로 브라우저에서 보기'));
    expect(frame(app)).toContain('요청');
    expect(frame(app)).toContain('┌');
    keys.send('/diagram');
    keys.send(ENTER);
    await waitFor(() => opened.length === 1);
    expect(opened[0]).toBe('flowchart LR\n  A[요청] --> B[응답]');
    await waitFor(() => screen().includes('브라우저에서 엽니다: C:/tmp/diagram.html'));
    keys.send('/diagram 2');
    keys.send(ENTER);
    await waitFor(() => screen().includes('1부터 1 사이의 번호입니다'));
    app.unmount();
  });

  it('offers the effort levels of the model in use and refuses others', async () => {
    const saved: unknown[] = [];
    const efforts: EffortPort = {
      current: () => ({
        model: 'deepseek-ai/DeepSeek-V4.1-Flash-1017',
        connection: 'deepseek',
        spec: { levels: ['none', 'low', 'high', 'xhigh', 'max'], numbers: true, note: 'vLLM 기준' },
        source: 'preset',
      }),
      save: (spec) => {
        saved.push(spec);
        return {
          model: 'deepseek-ai/DeepSeek-V4.1-Flash-1017',
          connection: 'deepseek',
          spec: { levels: spec?.levels ?? [], numbers: spec?.numbers ?? false },
          source: 'connection',
        };
      },
    };
    const { app, keys, agent, screen } = setup({ efforts });
    keys.send('/effort ');
    await waitFor(() => frame(app).includes('xhigh'));
    // default, the five levels, 1~100 and edit.
    expect(frame(app)).toContain('(1/8)');
    expect(frame(app)).not.toMatch(/^\s*›?\s*medium /m);
    keys.send(ESC);
    keys.send('\x15');
    keys.send('/effort medium');
    keys.send(ENTER);
    await waitFor(() => screen().includes('medium을(를) 받지 않습니다'));
    keys.send('/effort 80');
    keys.send(ENTER);
    await waitFor(() => agent.reasoningEffort === 80);

    // The editor: Space toggles "none" off, Enter saves; 80 is still allowed (numbers stay on).
    keys.send('/effort edit');
    keys.send(ENTER);
    await waitFor(() => frame(app).includes('추론 수준 목록'));
    expect(frame(app)).toContain('[x] none');
    expect(frame(app)).toContain('[ ] medium');
    keys.send(' ');
    await waitFor(() => frame(app).includes('[ ] none'));
    keys.send(ENTER);
    await waitFor(() => saved.length === 1);
    expect(saved[0]).toEqual({ levels: ['low', 'high', 'xhigh', 'max'], numbers: true });
    await waitFor(() => screen().includes('추론 수준 목록: low · high · xhigh · max'));
    expect(agent.reasoningEffort).toBe(80);

    // Turning numbers off drops the number in use; Delete goes back to the preset.
    keys.send('/effort edit');
    keys.send(ENTER);
    await waitFor(() => frame(app).includes('추론 수준 목록'));
    keys.send(`${ESC}[A`); // up from the first item wraps to "1~100"
    keys.send(' ');
    keys.send(ENTER);
    await waitFor(() => saved.length === 2);
    await waitFor(() => agent.reasoningEffort === undefined);
    keys.send('/effort edit');
    keys.send(ENTER);
    await waitFor(() => frame(app).includes('추론 수준 목록'));
    keys.send(`${ESC}[3~`); // Delete
    await waitFor(() => saved.length === 3);
    expect(saved[2]).toBeNull();
    app.unmount();
  });

  it('sets the reasoning effort with /effort, and still with the old /level', async () => {
    const { app, keys, agent } = setup();
    keys.send('/effort ');
    await waitFor(() => frame(app).includes('default'));
    expect(frame(app)).toContain('high');
    keys.send(ESC);
    keys.send('\x15'); // Ctrl+U
    keys.send('/level low');
    keys.send(ENTER);
    await waitFor(() => agent.reasoningEffort === 'low');
    app.unmount();
  });
});

describe('TUI: commands (ADR 0006)', () => {
  const runner = (level: 'L0' | 'L2'): ExecRunner => ({
    isolation: level === 'L0' ? 'none' : 'wsl',
    level,
    label: level === 'L0' ? '격리 없음 · 네트워크 제한 없음' : 'WSL 격리 · 네트워크 차단',
    probe: () => Promise.resolve({ ok: true, detail: 'ok' }),
    run: () =>
      Promise.resolve({
        exitCode: 0,
        output: 'all tests passed',
        outputBytes: 16,
        truncated: false,
        durationMs: 4,
        timedOut: false,
        cancelled: false,
      }),
  });
  const runTests = {
    toolCalls: [{ name: 'run_command', arguments: { command: 'npm test' } }],
  };

  it('asks with the command and where it runs, with no "for this session" choice', async () => {
    const { app, keys, screen } = setup({ exec: runner('L2'), script: [runTests, { text: '끝' }] });
    keys.send('테스트');
    keys.send(ENTER);
    await waitFor(() => frame(app).includes('? 명령 실행 승인: npm test'));
    expect(frame(app)).toContain('실행 위치: WSL 격리 · 네트워크 차단 (L2)');
    expect(frame(app)).toContain('1. 이번 명령 실행');
    expect(frame(app)).not.toContain('이 세션 동안');
    keys.send('1');
    await waitFor(() => screen().includes('✓ run_command npm test ('));
    app.unmount();
  });

  it('blinks the check while the command runs and shows its first output rows', async () => {
    let finish: () => void = () => undefined;
    const slow: ExecRunner = {
      ...runner('L2'),
      run: () =>
        new Promise((resolve) => {
          finish = () =>
            resolve({
              exitCode: 0,
              output: '1번째\n2번째\n3번째\n4번째\n5번째',
              outputBytes: 30,
              truncated: false,
              durationMs: 4,
              timedOut: false,
              cancelled: false,
            });
        }),
    };
    const { app, keys, screen } = setup({ exec: slow, script: [runTests, { text: '끝' }] });
    keys.send('테스트');
    keys.send(ENTER);
    await waitFor(() => frame(app).includes('? 명령 실행 승인: npm test'));
    // Waiting for the answer, the mark stays.
    expect(frame(app)).toContain('✓ run_command npm test');
    keys.send('1');
    // Running: the check blinks, shown then hidden (the rest of the line stays put).
    await waitFor(() => !frame(app).includes('? 명령 실행 승인'));
    await waitFor(() => /^ {2} {2}run_command npm test$/m.test(frame(app)), 5_000);
    await waitFor(() => /^ {2}✓ run_command npm test$/m.test(frame(app)), 5_000);
    finish();
    await waitFor(() => screen().includes('✓ run_command npm test ('));
    const text = screen();
    expect(text).toContain('3번째');
    expect(text).not.toContain('4번째');
    expect(text).toMatch(/… \d+줄 더 · Ctrl\+O로 전체 보기/);
    app.unmount();
  });

  it('marks the status line when commands run without isolation', () => {
    const { app } = setup({ exec: runner('L0') });
    expect(frame(app).split('\n').at(-2)).toMatch(/^수동 · 격리 없음 · /);
    app.unmount();
    const isolated = setup({ exec: runner('L2') });
    expect(frame(isolated.app)).not.toContain('격리 없음');
    isolated.app.unmount();
  });

  it('shows and changes the sandbox settings with /sandbox', async () => {
    const changes: unknown[] = [];
    const port: SandboxPort = {
      view: () => ({
        enabled: true,
        isolation: 'wsl',
        choices: [
          { id: 'wsl', label: 'WSL 격리', level: 'L2' },
          { id: 'none', label: '격리 없음', level: 'L0' },
        ],
        label: 'WSL 격리 · 네트워크 차단',
        level: 'L2',
        writable: ['.'],
        gitWritable: false,
        showHome: false,
        network: 'deny-all',
      }),
      set: (change) => {
        changes.push(change);
        return [];
      },
      check: () => Promise.resolve('확인됨: WSL 격리 동작 확인'),
    };
    const { app, keys, screen } = setup({ sandbox: port });
    keys.send('/sandbox status');
    keys.send(ENTER);
    await waitFor(() => screen().includes('명령 실행: WSL 격리 · 네트워크 차단 (L2)'));
    expect(screen()).toContain('.git 쓰기: 읽기 전용');
    for (const command of [
      '/sandbox use none',
      '/sandbox git on',
      '/sandbox write src test',
      '/sandbox net on',
    ]) {
      keys.send(command);
      keys.send(ENTER);
    }
    await waitFor(() => changes.length === 4);
    expect(changes).toEqual([
      { isolation: 'none' },
      { gitWritable: true },
      { writable: ['src', 'test'] },
      { network: 'allowlist' },
    ]);
    keys.send('/sandbox check');
    keys.send(ENTER);
    await waitFor(() => screen().includes('확인됨: WSL 격리 동작 확인'));
    app.unmount();
  });
});
