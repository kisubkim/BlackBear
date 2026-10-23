// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { describe, expect, it } from 'vitest';
import { render } from 'ink-testing-library';
import { Agent, Conversation, EventDispatcher } from '@blackbear/core';
import { MockProvider } from '@blackbear/providers';
import type { ChatMessage, MockTurn } from '@blackbear/providers';
import type { LoadedSession, SessionSummary } from '@blackbear/session';
import { ToolRegistry, builtinTools } from '@blackbear/tools';
import { App, ManualKeySource } from '@blackbear/tui';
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
  },
  messages: [
    { role: 'user', content: '예전 질문' },
    { role: 'assistant', content: '예전 답변' },
  ],
};

function setup(
  options: { script?: MockTurn[]; chunkDelayMs?: number; initial?: ChatMessage[] } = {},
) {
  const events = new EventDispatcher();
  const agent = new Agent(new Conversation(), {
    provider: new MockProvider({
      ...(options.script ? { script: options.script } : {}),
      chunkDelayMs: options.chunkDelayMs ?? 0,
    }),
    model: 'mock-echo',
    tools: new ToolRegistry(builtinTools()),
    policy: policyFrom({
      schemaVersion: 2,
      tools: { allowed: ['current_time'] },
      modelProfiles: { 'mock-echo': { maxMode: 'code' }, other: {} },
    }),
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
      title="Blackbear"
      subtitle="test"
      active={active}
      keys={keys}
      sessions={sessions}
      models={models}
      initialMessages={options.initial ?? []}
      flushMs={5}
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
    await waitFor(() => screen().includes('✓ current_time'));
    expect(screen()).toContain('⚙ current_time 실행 중');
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
    await waitFor(() => screen().includes('abcdef123456'));
    app.unmount();
  });

  it('opens the command popup on "/", selects with arrows and runs with Enter', async () => {
    const { app, keys, agent } = setup();
    keys.send('/');
    await waitFor(() => frame(app).includes('단축키와 명령 목록'));
    // Popup lists commands with descriptions; the first one is selected.
    expect(frame(app)).toContain('› /help');
    expect(frame(app)).toContain('Enter 실행');
    keys.send(`${ESC}[B`); // down → /new
    await waitFor(() => frame(app).includes('› /new'));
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
    keys.send('/model');
    keys.send(ENTER);
    await waitFor(() => screen().includes('(정책상 사용 불가)'));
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

  it('clears input with Ctrl+C before exiting', async () => {
    const { app, keys, screen } = setup();
    keys.send('지울 내용');
    await waitFor(() => screen().includes('지울 내용'));
    keys.send('\x03');
    await waitFor(() => !frame(app).includes('지울 내용'));
    app.unmount();
  });
});
