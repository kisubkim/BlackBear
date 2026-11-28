// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { describe, expect, it } from 'vitest';
import { Agent, Conversation, EventDispatcher } from '@blackbear/core';
import type { AgentEvent } from '@blackbear/core';
import { MockProvider } from '@blackbear/providers';
import { ToolRegistry, builtinTools } from '@blackbear/tools';
import { policyFrom } from '../../policy/test/helpers.js';

function setup() {
  const events = new EventDispatcher();
  const seen: AgentEvent[] = [];
  events.on('*', (e) => seen.push(e));
  const agent = new Agent(new Conversation('system'), {
    provider: new MockProvider({
      script: [{ text: 'a b c d e f' }, { text: '두 번째' }],
      chunkDelayMs: 20,
    }),
    model: 'mock-echo',
    tools: new ToolRegistry(builtinTools()),
    policy: policyFrom({
      schemaVersion: 3,
      tools: { allowed: ['current_time'] },
      modelProfiles: { 'mock-echo': { maxMode: 'auto' }, small: { maxMode: 'plan' } },
    }),
    mode: 'manual',
    events,
    maxIterations: 4,
    turnTimeoutMs: 5_000,
    maxContextChars: 10_000,
    workspaceRoot: process.cwd(),
  });
  return { agent, seen };
}

describe('changes asked for during a turn (ADR 0043)', () => {
  it('keeps the turn on its model and mode and applies the change when it ends', async () => {
    const { agent, seen } = setup();
    const turn = agent.runTurn('첫 질문');
    expect(agent.busy).toBe(true);
    agent.setModel('small');
    // The mode is lowered to what the pending model's profile allows.
    expect(agent.setMode('auto')).toBe('plan');
    expect(agent.model).toBe('mock-echo');
    expect(agent.mode).toBe('manual');
    expect(agent.pendingChanges).toEqual({ model: 'small', mode: 'plan' });

    const result = await turn;
    expect(result.status).toBe('completed');
    expect(agent.busy).toBe(false);
    expect(agent.model).toBe('small');
    expect(agent.mode).toBe('plan');
    expect(agent.pendingChanges).toEqual({});
    const types = seen.map((e) => e.type);
    // After the turn ended, never inside it.
    expect(types.indexOf('changes_applied')).toBeGreaterThan(types.indexOf('turn_end'));
    expect(seen.find((e) => e.type === 'changes_applied')).toEqual({
      type: 'changes_applied',
      model: 'small',
      mode: 'plan',
      conversationReset: false,
    });
  });

  it('changes at once between turns, and says nothing when nothing waited', async () => {
    const { agent, seen } = setup();
    await agent.runTurn('첫 질문');
    agent.setModel('small');
    expect(agent.model).toBe('small');
    expect(seen.some((e) => e.type === 'changes_applied')).toBe(false);
  });

  it('applies the last of several changes, also after a cancelled turn', async () => {
    const { agent } = setup();
    const controller = new AbortController();
    const turn = agent.runTurn('첫 질문', controller.signal);
    agent.setMode('plan');
    agent.setMode('auto');
    controller.abort();
    const result = await turn;
    expect(result.status).toBe('cancelled');
    expect(agent.mode).toBe('auto');
  });
});
