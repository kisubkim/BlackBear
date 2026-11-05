// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ErrorCode } from '@blackbear/shared';
import { Logger, MemorySink } from '@blackbear/telemetry';
import { Agent, Conversation, EventDispatcher, REPEAT_LIMIT } from '@blackbear/core';
import type { AgentEvent } from '@blackbear/core';
import { MockProvider } from '@blackbear/providers';
import type { MockTurn } from '@blackbear/providers';
import { ToolRegistry, builtinTools } from '@blackbear/tools';
import { policyFrom } from '../../policy/test/helpers.js';

const read = (path: string, extra: object = {}): MockTurn => ({
  toolCalls: [{ name: 'read_file', arguments: { path, ...extra } }],
});
const done: MockTurn = { text: '끝' };

function harness(script: MockTurn[]) {
  const workspace = mkdtempSync(join(tmpdir(), 'bb-repeat-'));
  writeFileSync(join(workspace, 'a.txt'), 'hello\n');
  writeFileSync(join(workspace, 'b.txt'), 'world\n');
  const dispatcher = new EventDispatcher();
  const events: AgentEvent[] = [];
  dispatcher.on('*', (e) => events.push(e));
  const sink = new MemorySink();
  const agent = new Agent(new Conversation('system'), {
    provider: new MockProvider({ script }),
    model: 'mock-echo',
    tools: new ToolRegistry(builtinTools()),
    policy: policyFrom({
      schemaVersion: 3,
      modelProfiles: { 'mock-echo': { maxMode: 'auto' } },
      tools: { allowed: ['read_file', 'list_dir', 'create_file'] },
    }),
    mode: 'auto',
    events: dispatcher,
    logger: new Logger({ level: 'debug', sink }),
    turnTimeoutMs: 5_000,
    maxContextChars: 100_000,
    workspaceRoot: workspace,
  });
  const denied = () =>
    events.filter((e) => e.type === 'tool_denied' && e.reason === 'repeated_call').length;
  const ran = () => events.filter((e) => e.type === 'tool_result').length;
  return { agent, events, sink, denied, ran };
}

describe('repeated tool calls (same tool, same arguments)', () => {
  it('runs the same call up to the limit, then refuses it and stops a stuck model', async () => {
    expect(REPEAT_LIMIT).toBe(3);
    // The same call five times; argument order does not hide a repeat.
    const reordered: MockTurn = {
      toolCalls: [{ name: 'read_file', arguments: { startLine: 1, path: 'a.txt' } }],
    };
    const same = read('a.txt', { startLine: 1 });
    const script = [same, reordered, same, reordered, same, done];
    const h = harness(script);
    const result = await h.agent.runTurn('읽어');
    // Three run; the 4th and 5th are refused, and two refused answers in a row stop the turn.
    expect(h.ran()).toBe(3);
    expect(h.denied()).toBe(2);
    expect(result.status).toBe('repeated');
    expect(result.error?.code).toBe(ErrorCode.AgentRepeatedCalls);
    expect(result.error?.message).toContain('read_file');
    // The model was told why, so it can change course.
    const told = h.agent.conversation.messages.filter(
      (m) => m.role === 'tool' && m.content.includes(ErrorCode.AgentRepeatedCalls),
    );
    expect(told).toHaveLength(2);
    expect(JSON.stringify(h.sink.records)).toContain('repeated_call');
  });

  it('does not count different calls: many different reads all run', async () => {
    const files = ['a.txt', 'b.txt'];
    const script = [
      ...Array.from({ length: 12 }, (_, i) => read(files[i % 2] ?? 'a.txt', { startLine: i + 1 })),
      done,
    ];
    const h = harness(script);
    const result = await h.agent.runTurn('여러 번 읽어');
    expect(result.status).toBe('completed');
    expect(h.denied()).toBe(0);
    expect(h.ran()).toBe(12);
  });

  it('lets the model read a file again after something was written', async () => {
    const write: MockTurn = {
      toolCalls: [{ name: 'create_file', arguments: { path: 'new.txt', content: 'x\n' } }],
    };
    const script = [read('a.txt'), read('a.txt'), read('a.txt'), write, read('a.txt'), done];
    const h = harness(script);
    const result = await h.agent.runTurn('읽고 쓰고 다시 읽어');
    expect(result.status).toBe('completed');
    expect(h.denied()).toBe(0);
  });

  it('keeps going when only one repeat is refused and the model changes course', async () => {
    const script = [
      read('a.txt'),
      read('a.txt'),
      read('a.txt'),
      read('a.txt'),
      read('b.txt'),
      done,
    ];
    const h = harness(script);
    const result = await h.agent.runTurn('읽어');
    expect(result.status).toBe('completed');
    expect(h.denied()).toBe(1);
  });
});
