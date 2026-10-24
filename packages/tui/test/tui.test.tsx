// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { describe, expect, it } from 'vitest';
import { render } from 'ink-testing-library';
import { Agent, Conversation, EventDispatcher } from '@blackbear/core';
import { MockProvider } from '@blackbear/providers';
import type { ChatMessage, MockTurn } from '@blackbear/providers';
import type { LoadedSession, SessionSummary } from '@blackbear/session';
import { ToolRegistry, builtinTools } from '@blackbear/tools';
import { App, ManualKeySource, PromptApprovals } from '@blackbear/tui';
import type { ActiveTurn, ModelPort, SessionPort } from '@blackbear/tui';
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
  constructor(private readonly saved: LoadedSession) {}
  list(): SessionSummary[] {
    return [this.saved.summary];
  }
  resume(id: string): LoadedSession {
    if (!this.saved.summary.id.startsWith(id)) throw new Error(`세션을 찾을 수 없습니다: ${id}`);
    this.currentId = this.saved.summary.id;
    return this.saved;
  }
  startNew(): void {
    this.started++;
    this.currentId = undefined;
  }
}

const SAVED: LoadedSession = {
  summary: {
    id: 'abcdef123456',
    title: '이전 대화',
    createdAt: new Date(0),
    updatedAt: new Date(0),
    model: 'mock-echo',
    mode: 'ask',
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
  } = {},
) {
  const events = new EventDispatcher();
  const approvals = new PromptApprovals();
  const agent = new Agent(new Conversation(), {
    provider: new MockProvider({
      ...(options.script ? { script: options.script } : {}),
      chunkDelayMs: options.chunkDelayMs ?? 0,
    }),
    model: 'mock-echo',
    tools: new ToolRegistry(builtinTools()),
    policy: policyFrom({
      schemaVersion: 2,
      tools: {
        allowed: ['current_time', 'list_dir'],
        ...(options.askRead ? { approval: { read: 'ask' } } : {}),
      },
      modelProfiles: { 'mock-echo': { maxMode: 'code' }, other: {} },
    }),
    approvals,
    events,
    maxIterations: 4,
    turnTimeoutMs: 5_000,
    maxContextChars: 10_000,
    workspaceRoot: process.cwd(),
  });
  const active: ActiveTurn = { controller: null };
  const keys = new ManualKeySource();
  const sessions = new FakeSessions(SAVED);
  const models: ModelPort = {
    list: () =>
      Promise.resolve([
        { id: 'mock-echo', allowed: true },
        { id: 'gpt-x', allowed: false },
      ]),
    select: (id) => {
      if (id !== 'other')
        return { ok: false, reason: `관리자 정책이 허용하지 않은 모델입니다: ${id}` };
      agent.setModel(id);
      return { ok: true };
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
      statusLines={() => ['상태', '  모델      mock-echo']}
      active={active}
      keys={keys}
      sessions={sessions}
      models={models}
      initialMessages={options.initial ?? []}
      flushMs={5}
      approvals={approvals}
    />,
  );
  const screen = (): string => plainFrames(app.frames).join('\n');
  return { app, active, keys, agent, sessions, screen };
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
    expect(frame(app).match(/[⚙✓✗] current_time/g)).toHaveLength(1);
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
    keys.send('/se');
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
    keys.send(`${ESC}[B`); // down → /mode
    await waitFor(() => frame(app).includes('› /mode'));
    keys.send(ENTER);
    await waitFor(() => plainFrames(app.frames).join('\n').includes('에이전트 모드'));
    // The command ran; nothing was sent to the model.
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
    expect(frame(app)).toContain('› /resume');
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
    expect(frame(app)).toContain('› /he');
    app.unmount();
  });

  it('separates output and input with a line and pins the input to the bottom', () => {
    const { app } = setup();
    const rows = frame(app).split('\n');
    expect(rows.some((r) => /^─{20,}$/.test(r))).toBe(true);
    // Editor and status line are the last two rows of the live region.
    expect(rows.at(-2)).toContain('메시지를 입력하세요');
    expect(rows.at(-1)).toContain('mock-echo');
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

  it('reports modes that are not available yet', async () => {
    const { app, keys, agent, screen } = setup();
    keys.send('/mode code');
    keys.send(ENTER);
    await waitFor(() => screen().includes('아직 사용할 수 없습니다'));
    expect(agent.mode).toBe('ask');
    keys.send(`${ESC}[Z`); // Shift+Tab
    await waitFor(() => screen().includes('사용 가능한 모드'));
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
    expect(frame(app)).toContain('› 기다리던 질문');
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

  it('lists saved sessions to pick from after "/resume "', async () => {
    const { app, keys, sessions, screen } = setup();
    keys.send('/resume ');
    await waitFor(() => frame(app).includes('마지막 질문: 예전 질문의 마지막'));
    expect(frame(app)).not.toContain('abcdef12');
    expect(frame(app)).toContain('이전 대화');
    expect(frame(app)).toContain('Enter 선택');
    keys.send(ENTER);
    await waitFor(() => sessions.currentId === 'abcdef123456');
    await waitFor(() => screen().includes('예전 답변'));
    app.unmount();
  });

  it('offers modes and models as argument choices', async () => {
    const { app, keys } = setup();
    keys.send('/mode ');
    await waitFor(() => frame(app).includes('Ask (질의응답'));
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
    await waitFor(() => screen().includes('모델      mock-echo'));
    app.unmount();
  });

  it('separates the question and the answer with a blank line and prefixes', async () => {
    const { app, keys, screen } = setup();
    keys.send('간격 확인');
    keys.send(ENTER);
    await waitFor(() => screen().includes('입력하신 내용: 간격 확인'));
    const rows = frame(app).split('\n');
    const q = rows.findIndex((r) => r.startsWith('› 간격 확인'));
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
    keys.send('/');
    await waitFor(() => frame(app).includes('Enter 실행'));
    const rows = frame(app).split('\n');
    expect(separatorRow()).toBe(before);
    // The list sits right above the separator; the input stays right below it.
    expect(rows[before - 1]).toContain('/exit');
    expect(rows[before + 1]).toContain('› /');
    app.unmount();
  });

  it('clears the screen for /resume and /new instead of appending below the old chat', async () => {
    const { app, keys, sessions, screen } = setup();
    keys.send('지금 대화');
    keys.send(ENTER);
    await waitFor(() => screen().includes('입력하신 내용: 지금 대화'));
    keys.send('/resume ');
    await waitFor(() => frame(app).includes('마지막 질문'));
    keys.send(ENTER);
    await waitFor(() => sessions.currentId === 'abcdef123456');
    await waitFor(() => frame(app).includes('이전 대화를 이어갑니다'));
    expect(frame(app)).toContain('예전 답변');
    expect(frame(app)).not.toContain('지금 대화');
    keys.send('/new');
    keys.send(ENTER);
    await waitFor(() => sessions.started === 1);
    await waitFor(() => !frame(app).includes('예전 답변'));
    app.unmount();
  });

  it('shows mode and model in the status line, without session details', () => {
    const { app } = setup();
    const status = frame(app).split('\n').at(-1) ?? '';
    expect(status).toContain('Ask · mock-echo');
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
    expect(rows[0]).toContain('› 긴 답변 요청');
    expect(frame(app)).toContain('답변 줄 39');
    // Wheel up and PgUp scroll back; the input and status line stay at the bottom.
    keys.send(`${ESC}[<64;10;10M`);
    keys.send(`${ESC}[5~`);
    await waitFor(() => !frame(app).includes('답변 줄 39'));
    rows = frame(app).split('\n');
    expect(rows.at(-1)).toContain('아래');
    expect(rows.at(-2)).toContain('메시지를 입력하세요');
    // PgDn back to the end.
    for (let i = 0; i < 5; i++) keys.send(`${ESC}[6~`);
    await waitFor(() => frame(app).includes('답변 줄 39'));
    app.unmount();
  });

  it('runs a popup item clicked with the mouse', async () => {
    const { app, keys, screen } = setup();
    keys.send('/st');
    await waitFor(() => frame(app).includes('› /status'));
    const rows = frame(app).split('\n');
    const y = rows.findIndex((r) => r.includes('/status')) + 1; // 1-based screen row
    keys.send(`${ESC}[<0;5;${y}M`);
    await waitFor(() => screen().includes('모델      mock-echo'));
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
    await waitFor(() => /[✦✧] .*\(([1-9]\d*)초/.test(frame(app)), 300);
    await waitFor(() => !frame(app).includes('Esc 취소'), 5_000);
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
      '  2. 이 세션 동안 list_dir 허용',
      '  3. 거부 (Esc)',
    ]);
    expect(frame(app)).toContain('승인 기다리는 중: list_dir');
    // Typing does not reach the editor while the question is open.
    keys.send('x');
    expect(frame(app)).not.toContain('› x');
    keys.send('1');
    await waitFor(() => screen().includes('✓ list_dir packages'));
    expect(frame(app)).not.toContain('? 도구 실행 승인');
    app.unmount();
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
    await waitFor(() => frame(app).includes('Ctrl+O 도구 상세 펼치기'));
    expect(frame(app)).not.toContain('    tui/');
    keys.send('\x0f');
    await waitFor(() => frame(app).includes('    tui/'));
    expect(frame(app)).toContain('Ctrl+O 도구 상세 접기');
    keys.send('\x0f');
    await waitFor(() => !frame(app).includes('    tui/'));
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
