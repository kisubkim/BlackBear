// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { describe, expect, it } from 'vitest';
import { Logger, MemorySink } from '@blackbear/telemetry';
import { Agent, Conversation, EventDispatcher } from '@blackbear/core';
import type { AgentEvent } from '@blackbear/core';
import { MockProvider } from '@blackbear/providers';
import type { MockTurn } from '@blackbear/providers';
import { ToolRegistry, builtinTools } from '@blackbear/tools';
import type { UserAnswer, UserQuestion, UserQuestionPort } from '@blackbear/tools';
import { policyFrom } from '../../policy/test/helpers.js';

/** Every reply calls a tool again: the turn only ends at the limit. */
const again: MockTurn = { toolCalls: [{ name: 'current_time', arguments: {} }] };

class Answers implements UserQuestionPort {
  readonly asked: UserQuestion[] = [];
  constructor(private readonly answers: UserAnswer[]) {}
  ask(question: UserQuestion): Promise<UserAnswer> {
    this.asked.push(question);
    return Promise.resolve(this.answers.shift() ?? { kind: 'dismissed' });
  }
}

function harness(options: { questions?: UserQuestionPort; askToContinue?: boolean }) {
  const dispatcher = new EventDispatcher();
  const events: AgentEvent[] = [];
  dispatcher.on('*', (e) => events.push(e));
  const sink = new MemorySink();
  const agent = new Agent(new Conversation('system'), {
    provider: new MockProvider({ script: Array(20).fill(again) }),
    model: 'mock-echo',
    tools: new ToolRegistry(builtinTools()),
    policy: policyFrom({
      schemaVersion: 3,
      modelProfiles: { 'mock-echo': { maxMode: 'auto' } },
      tools: { allowed: ['current_time'] },
      agent: {
        maxIterations: 2,
        ...(options.askToContinue === undefined ? {} : { askToContinue: options.askToContinue }),
      },
    }),
    ...(options.questions ? { questions: options.questions } : {}),
    events: dispatcher,
    logger: new Logger({ level: 'debug', sink }),
    turnTimeoutMs: 5_000,
    maxContextChars: 100_000,
    workspaceRoot: process.cwd(),
  });
  return { agent, events, sink };
}

const goOn: UserAnswer = { kind: 'choice', index: 0, text: '' };
const stop: UserAnswer = { kind: 'choice', index: 1, text: '' };

describe('iteration limit in interactive sessions', () => {
  it('asks at the limit and goes on block by block while the person says so', async () => {
    const questions = new Answers([goOn, stop]);
    const { agent, events, sink } = harness({ questions });
    const result = await agent.runTurn('큰 작업');
    expect(questions.asked).toHaveLength(2);
    expect(questions.asked[0]).toEqual({
      question: '모델 호출 한도(2회)에 도달했습니다. 작업을 계속할까요?',
      options: ['2회 더 진행', '여기서 멈추기'],
    });
    expect(questions.asked[1]?.question).toContain('모델 호출 한도(4회)');
    expect(result.status).toBe('max_iterations');
    expect(result.iterations).toBe(4);
    expect(result.error?.message).toContain('모델 호출 4회');
    // The progress events carry the extended limit.
    const progress = events.filter((e) => e.type === 'iteration_start');
    expect(progress.map((e) => (e as { maxIterations: number }).maxIterations)).toEqual([
      2, 2, 4, 4,
    ]);
    expect(JSON.stringify(sink.records)).toContain('agent.iterations_continue');
  });

  it('stops when the person closes the question', async () => {
    const questions = new Answers([{ kind: 'dismissed' }]);
    const { agent } = harness({ questions });
    const result = await agent.runTurn('큰 작업');
    expect(result.iterations).toBe(2);
    expect(result.status).toBe('max_iterations');
  });

  it('does not ask when the admin turned it off, or when nobody can answer', async () => {
    const questions = new Answers([goOn]);
    const off = harness({ questions, askToContinue: false });
    expect((await off.agent.runTurn('큰 작업')).iterations).toBe(2);
    expect(questions.asked).toEqual([]);
    const nobody = harness({});
    expect((await nobody.agent.runTurn('큰 작업')).iterations).toBe(2);
  });
});
