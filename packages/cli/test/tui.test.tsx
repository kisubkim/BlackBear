// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { describe, expect, it } from 'vitest';
import { render } from 'ink-testing-library';
import { Agent, Conversation, EventDispatcher } from '@blackbear/core';
import { App } from '../src/tui/App.js';
import type { ActiveTurn } from '../src/tui/App.js';
import { policyFrom } from '../../policy/test/helpers.js';
import { MockProvider } from '@blackbear/providers';
import type { MockTurn } from '@blackbear/providers';
import { ToolRegistry, builtinTools } from '@blackbear/tools';

const ENTER = '\r';
const ESC = '\u001B';

function setup(script?: MockTurn[], chunkDelayMs = 0) {
  const events = new EventDispatcher();
  const agent = new Agent(new Conversation(), {
    provider: new MockProvider({ ...(script ? { script } : {}), chunkDelayMs }),
    model: 'mock-echo',
    tools: new ToolRegistry(builtinTools()),
    policy: policyFrom({ schemaVersion: 1, tools: { allowed: ['current_time'] } }),
    events,
    maxIterations: 4,
    turnTimeoutMs: 5_000,
    maxContextChars: 10_000,
    workspaceRoot: process.cwd(),
  });
  const active: ActiveTurn = { controller: null };
  const app = render(
    <App
      agent={agent}
      events={events}
      title="Blackbear"
      subtitle="test"
      active={active}
      flushMs={5}
    />,
  );
  return { app, active };
}

async function waitFor(predicate: () => boolean, timeoutMs = 2_000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error('timeout waiting for condition');
    await new Promise((r) => setTimeout(r, 10));
  }
}

async function type(app: ReturnType<typeof render>, text: string): Promise<void> {
  // ink-text-input needs separate writes for the text and Enter.
  app.stdin.write(text);
  await new Promise((r) => setTimeout(r, 20));
  app.stdin.write(ENTER);
}

describe('TUI', () => {
  it('starts, accepts input and renders the streamed answer', async () => {
    const { app } = setup();
    expect(app.lastFrame()).toContain('Blackbear');
    await type(app, '안녕');
    await waitFor(() => app.frames.join('\n').includes('(mock) 입력하신 내용: 안녕'));
    app.unmount();
  });

  it('renders tool events', async () => {
    const { app } = setup();
    await type(app, '지금 시간?');
    await waitFor(() => app.frames.join('\n').includes('✓ current_time'));
    expect(app.frames.join('\n')).toContain('⚙ current_time 실행 중');
    app.unmount();
  });

  it('cancels a running turn with Esc and stays usable', async () => {
    const { app, active } = setup(
      [{ text: 'a b c d e f g h i j k l m n o p q r s t u v w x y z' }],
      40,
    );
    await type(app, 'long');
    await waitFor(() => active.controller !== null);
    app.stdin.write(ESC);
    await waitFor(() => app.frames.join('\n').includes('BB_AGENT_CANCELLED'));
    await waitFor(() => active.controller === null);
    await type(app, 'next');
    await waitFor(() => app.frames.join('\n').includes('입력하신 내용: next'));
    app.unmount();
  });

  it('shows errors for unknown slash commands', async () => {
    const { app } = setup();
    await type(app, '/nope');
    await waitFor(() => app.frames.join('\n').includes('알 수 없는 명령입니다: /nope'));
    app.unmount();
  });
});
