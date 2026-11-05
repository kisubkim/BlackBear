// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { describe, expect, it } from 'vitest';
import { BlackbearError, ErrorCode } from '@blackbear/shared';
import { Logger, MemorySink } from '@blackbear/telemetry';
import { Agent, Conversation, EventDispatcher } from '@blackbear/core';
import type { AgentEvent } from '@blackbear/core';
import type { EffectivePolicy } from '@blackbear/policy';
import { policyFrom } from '../../policy/test/helpers.js';
import { MockProvider } from '@blackbear/providers';
import type { LlmProvider, MockTurn } from '@blackbear/providers';
import { ToolRegistry, builtinTools } from '@blackbear/tools';
import type { Tool } from '@blackbear/tools';

const ADMIN = {
  schemaVersion: 1,
  network: { allowedEndpoints: [{ url: 'http://10.0.0.5:8000/v1' }] },
  tools: { allowed: ['current_time', 'echo_tool', 'run_shell', 'plugin'] },
  agent: { maxIterations: 20 },
};

const echoTool: Tool = {
  spec: { name: 'echo_tool', description: 'echo', parameters: { type: 'object' } },
  trust: 'builtin',
  category: 'read',
  capabilities: [],
  execute: (args) => Promise.resolve(`echo:${JSON.stringify(args)}`),
};
const shellTool: Tool = {
  spec: { name: 'run_shell', description: 'shell', parameters: { type: 'object' } },
  trust: 'builtin',
  category: 'execute',
  capabilities: ['shell.exec'],
  execute: () => Promise.reject(new Error('must never run')),
};

interface Harness {
  agent: Agent;
  events: AgentEvent[];
  sink: MemorySink;
  provider: LlmProvider;
}

function harness(
  options: {
    script?: MockTurn[];
    provider?: LlmProvider;
    maxIterations?: number;
    turnTimeoutMs?: number;
    policy?: EffectivePolicy;
    chunkDelayMs?: number;
    contextTokens?: number;
  } = {},
): Harness {
  const provider =
    options.provider ??
    new MockProvider({
      ...(options.script ? { script: options.script } : {}),
      chunkDelayMs: options.chunkDelayMs ?? 0,
    });
  const dispatcher = new EventDispatcher();
  const events: AgentEvent[] = [];
  dispatcher.on('*', (e) => events.push(e));
  const sink = new MemorySink();
  const agent = new Agent(new Conversation('system'), {
    provider,
    model: 'mock-echo',
    tools: new ToolRegistry([...builtinTools(), echoTool, shellTool]),
    policy: options.policy ?? policyFrom(ADMIN),
    events: dispatcher,
    logger: new Logger({ level: 'debug', sink }),
    ...(options.maxIterations === undefined ? {} : { maxIterations: options.maxIterations }),
    turnTimeoutMs: options.turnTimeoutMs ?? 5_000,
    maxContextChars: 100_000,
    contextTokens: options.contextTokens,
    workspaceRoot: process.cwd(),
  });
  return { agent, events, sink, provider };
}

const loopForever: MockTurn = {
  text: 'again',
  toolCalls: [{ name: 'echo_tool', arguments: { n: 1 } }],
};

describe('Agent loop', () => {
  it('completes a plain mock conversation with streaming deltas', async () => {
    const { agent, events } = harness();
    const result = await agent.runTurn('안녕');
    expect(result.status).toBe('completed');
    expect(result.text).toBe('(mock) 입력하신 내용: 안녕');
    const deltas = events.filter((e) => e.type === 'assistant_delta');
    expect(deltas.length).toBeGreaterThan(1);
    expect(events.map((e) => e.type)).toEqual([
      'turn_start',
      'iteration_start',
      ...deltas.map(() => 'assistant_delta'),
      'assistant_message',
      'turn_end',
    ]);
    expect(agent.conversation.messages.map((m) => m.role)).toEqual(['user', 'assistant']);
  });

  it('runs an allowed tool and feeds the result back', async () => {
    const { agent, events } = harness({
      script: [
        { text: 'calling', toolCalls: [{ name: 'echo_tool', arguments: { a: 1 } }] },
        { text: 'done' },
      ],
    });
    const result = await agent.runTurn('go');
    expect(result).toMatchObject({ status: 'completed', iterations: 2, text: 'done' });
    expect(events.filter((e) => e.type === 'tool_result')).toMatchObject([
      { toolName: 'echo_tool', ok: true },
    ]);
    const toolMessage = agent.conversation.messages.find((m) => m.role === 'tool');
    expect(toolMessage).toMatchObject({ content: 'echo:{"a":1}' });
  });

  it('stops at the explicit maximum iteration limit', async () => {
    const { agent, events } = harness({ script: Array(10).fill(loopForever), maxIterations: 3 });
    const result = await agent.runTurn('loop');
    expect(result.status).toBe('max_iterations');
    expect(result.iterations).toBe(3);
    expect(result.error?.code).toBe(ErrorCode.AgentMaxIterations);
    expect(events.filter((e) => e.type === 'iteration_start')).toHaveLength(3);
    expect(events.at(-1)).toMatchObject({
      type: 'turn_end',
      status: 'max_iterations',
      iterations: 3,
    });
  });

  it('caps maxIterations by the policy', () => {
    const { agent } = harness({
      maxIterations: 50,
      policy: policyFrom({ ...ADMIN, agent: { maxIterations: 4 } }),
    });
    expect(agent.maxIterations).toBe(4);
  });

  it('says which setting set the limit when a turn stops at it, and that it can go on', async () => {
    const { agent } = harness({
      script: Array(10).fill(loopForever),
      policy: policyFrom(
        { ...ADMIN, agent: { maxIterations: 20 } },
        { agent: { maxIterations: 2 } },
      ),
    });
    // Without a caller limit the policy decides: the user's 2 below the admin's 20.
    const limit = agent.iterationLimit();
    expect(limit.value).toBe(2);
    expect(limit.by).toBe('사용자 설정 agent.maxIterations');
    const result = await agent.runTurn('loop');
    expect(result.status).toBe('max_iterations');
    expect(result.iterations).toBe(2);
    const message = result.error?.message ?? '';
    expect(message).toContain('최대 반복 횟수(2회');
    expect(message).toContain('관리자 정책 agent.maxIterations 20');
    expect(message).toContain('사용자 설정 agent.maxIterations 2 (적용)');
    expect(message).toContain('"계속"');
  });

  it('runs up to the admin limit when the user sets none', () => {
    const { agent } = harness({ policy: policyFrom({ ...ADMIN, agent: { maxIterations: 20 } }) });
    expect(agent.iterationLimit()).toMatchObject({
      value: 20,
      by: '관리자 정책 agent.maxIterations',
    });
  });

  it('denies shell tools even when allowlisted, and never executes them', async () => {
    const { agent, events, sink } = harness({
      script: [
        { toolCalls: [{ name: 'run_shell', arguments: { cmd: 'rm -rf /' } }] },
        { text: 'ok' },
      ],
    });
    const result = await agent.runTurn('x');
    expect(result.status).toBe('completed');
    expect(events.find((e) => e.type === 'tool_denied')).toMatchObject({
      toolName: 'run_shell',
      reason: 'shell_disabled',
    });
    const audit = sink.records.find((r) => r.event === 'security.tool.denied');
    expect(audit).toMatchObject({
      category: 'security',
      data: { tool: 'run_shell', reason: 'shell_disabled' },
    });
    expect(JSON.stringify(sink.records)).not.toContain('rm -rf');
  });

  it('denies unknown and non-allowlisted tools', async () => {
    const { agent, events } = harness({
      policy: policyFrom({ ...ADMIN, tools: { allowed: [] } }),
      script: [
        {
          toolCalls: [
            { name: 'current_time', arguments: {} },
            { name: 'nope', arguments: {} },
          ],
        },
        { text: 'ok' },
      ],
    });
    await agent.runTurn('x');
    expect(
      events.filter((e) => e.type === 'tool_denied').map((e) => (e as { reason: string }).reason),
    ).toEqual(['not_allowlisted', 'unknown_tool']);
  });

  it('advertises only permitted tools to the model', async () => {
    const { agent, provider } = harness();
    await agent.runTurn('hi');
    const names = (provider as MockProvider).requests[0]?.tools?.map((t) => t.name);
    expect(names).toEqual(['current_time', 'echo_tool']);
  });

  it('reports invalid tool arguments to the model instead of failing the turn', async () => {
    const provider: LlmProvider = {
      id: 'raw',
      label: 'raw',
      supportsTools: true,
      listModels: () => Promise.resolve([]),
      async *streamChat(req) {
        if (req.messages.some((m) => m.role === 'tool')) {
          yield { type: 'text', delta: 'recovered' };
        } else {
          yield {
            type: 'tool_call',
            call: { id: 'c1', name: 'echo_tool', arguments: '{bad json' },
          };
        }
        yield { type: 'finish', reason: 'stop' };
      },
    };
    const { agent } = harness({ provider });
    const result = await agent.runTurn('x');
    expect(result.status).toBe('completed');
    expect(agent.conversation.messages.find((m) => m.role === 'tool')?.content).toContain(
      ErrorCode.ToolArgsInvalid,
    );
  });

  it('cancels a streaming turn and keeps the history well-formed', async () => {
    const { agent, events } = harness({
      script: [{ text: 'one two three four five six seven eight' }],
      chunkDelayMs: 20,
    });
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 50);
    const result = await agent.runTurn('x', controller.signal);
    expect(result.status).toBe('cancelled');
    expect(result.error?.code).toBe(ErrorCode.AgentCancelled);
    expect(events.at(-1)).toMatchObject({ type: 'turn_end', status: 'cancelled' });
    expect(agent.conversation.messages.map((m) => m.role)).toEqual(['user', 'assistant']);
    // The next turn still works.
    expect((await agent.runTurn('again')).status).toBe('completed');
  });

  it('times out a turn', async () => {
    const { agent } = harness({
      script: [{ text: 'a b c d e f g h i j k l' }],
      chunkDelayMs: 30,
      turnTimeoutMs: 60,
    });
    const result = await agent.runTurn('x');
    expect(result.status).toBe('timeout');
    expect(result.error?.code).toBe(ErrorCode.AgentTimeout);
  });

  it('surfaces provider errors with their code and operation ID', async () => {
    const error = new BlackbearError(ErrorCode.ProviderServerError, 'LLM 서버 오류 (HTTP 500).');
    const { agent, events } = harness({ script: [{ text: 'partial ', error }] });
    const result = await agent.runTurn('x');
    expect(result.status).toBe('error');
    expect(result.error).toMatchObject({ code: ErrorCode.ProviderServerError, opId: result.opId });
    expect(events.find((e) => e.type === 'error')).toMatchObject({
      code: ErrorCode.ProviderServerError,
    });
    expect(agent.conversation.messages.at(-1)).toEqual({ role: 'assistant', content: 'partial ' });
  });

  it('trims old history to the token budget and reports it once per turn', async () => {
    const { agent, events, provider } = harness({ contextTokens: 600 });
    for (let i = 0; i < 6; i++) await agent.runTurn(`질문 ${i} ${'가'.repeat(120)}`);
    const trims = events.filter((e) => e.type === 'context_trimmed');
    expect(trims.length).toBeGreaterThan(0);
    expect(trims.length).toBeLessThanOrEqual(6);
    const last = (provider as MockProvider).requests.at(-1);
    expect(last?.messages.length).toBeLessThan(agent.conversation.length);
    expect(last?.messages.at(-1)).toMatchObject({ role: 'user' });
  });

  it('never writes prompt or answer text to the log', async () => {
    const { agent, sink } = harness();
    await agent.runTurn('TOP-SECRET-PROMPT');
    expect(JSON.stringify(sink.records)).not.toContain('TOP-SECRET-PROMPT');
    expect(
      sink.records.some((r) => r.event === 'agent.turn_end' && r.opId?.startsWith('turn_')),
    ).toBe(true);
  });
});
