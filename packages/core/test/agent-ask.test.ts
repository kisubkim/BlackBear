// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { describe, expect, it } from 'vitest';
import { Logger, MemorySink } from '@blackbear/telemetry';
import { Agent, Conversation, EventDispatcher } from '@blackbear/core';
import type { AgentEvent } from '@blackbear/core';
import type { AgentMode } from '@blackbear/policy';
import { MockProvider } from '@blackbear/providers';
import type { MockTurn } from '@blackbear/providers';
import {
  ToolRegistry,
  answerText,
  askUserTool,
  builtinTools,
  parseUserQuestion,
} from '@blackbear/tools';
import type { UserAnswer, UserQuestion, UserQuestionPort } from '@blackbear/tools';
import { policyFrom } from '../../policy/test/helpers.js';

const QUESTION = '비밀 질문 문구 9f2a';
const ANSWER = '비밀 답변 문구 31c7';

const asks: MockTurn = {
  toolCalls: [{ name: 'ask_user', arguments: { question: QUESTION, options: ['가', '나'] } }],
};

class FakeQuestions implements UserQuestionPort {
  readonly asked: UserQuestion[] = [];
  constructor(private readonly answer: UserAnswer) {}
  ask(question: UserQuestion): Promise<UserAnswer> {
    this.asked.push(question);
    return Promise.resolve(this.answer);
  }
}

function harness(options: { questions?: UserQuestionPort; mode?: AgentMode; askUser?: boolean }) {
  const provider = new MockProvider({ script: [asks, { text: '끝' }] });
  const dispatcher = new EventDispatcher();
  const events: AgentEvent[] = [];
  dispatcher.on('*', (e) => events.push(e));
  const sink = new MemorySink();
  const agent = new Agent(new Conversation('system'), {
    provider,
    model: 'mock-echo',
    tools: new ToolRegistry(builtinTools()),
    policy: policyFrom({
      schemaVersion: 3,
      modelProfiles: { 'mock-echo': { maxMode: 'auto' } },
      // ask_user is on by default: it needs no allowlist entry.
      tools: {
        allowed: ['current_time'],
        ...(options.askUser === false ? { askUser: false } : {}),
      },
    }),
    ...(options.mode ? { mode: options.mode } : {}),
    ...(options.questions ? { questions: options.questions } : {}),
    events: dispatcher,
    logger: new Logger({ level: 'debug', sink }),
    maxIterations: 4,
    turnTimeoutMs: 5_000,
    maxContextChars: 100_000,
    workspaceRoot: process.cwd(),
  });
  const offered = (): string[] =>
    (provider.requests[0]?.tools ?? []).map((t: { name: string }) => t.name);
  return { agent, provider, events, sink, offered };
}

describe('ask_user (ADR 0019)', () => {
  it('asks through the port, even in Plan mode, and sends the answer to the model', async () => {
    const questions = new FakeQuestions({ kind: 'choice', index: 1, text: ANSWER });
    const h = harness({ questions, mode: 'plan' });
    const result = await h.agent.runTurn('정해줘', new AbortController().signal);
    expect(result.status).toBe('completed');
    expect(h.offered()).toContain('ask_user');
    expect(questions.asked).toEqual([{ question: QUESTION, options: ['가', '나'] }]);
    const toModel = JSON.stringify(h.provider.requests[1]);
    expect(toModel).toContain(ANSWER);
    const shown = h.events.find((e) => e.type === 'tool_result');
    expect(shown).toMatchObject({ ok: true, summary: `답: ${ANSWER}` });
    // No approval question for asking a question.
    expect(h.events.some((e) => e.type === 'tool_denied')).toBe(false);
  });

  it('keeps the question and the answer out of the logs', async () => {
    const h = harness({ questions: new FakeQuestions({ kind: 'text', text: ANSWER }) });
    await h.agent.runTurn('정해줘', new AbortController().signal);
    const logs = JSON.stringify(h.sink.records);
    expect(logs).not.toContain(QUESTION);
    expect(logs).not.toContain(ANSWER);
    expect(logs).toContain('ask_user');
  });

  it('is not offered, and is refused, where nobody can answer', async () => {
    const h = harness({});
    await h.agent.runTurn('정해줘', new AbortController().signal);
    expect(h.offered()).not.toContain('ask_user');
    expect(h.events.find((e) => e.type === 'tool_denied')).toMatchObject({
      toolName: 'ask_user',
      reason: 'ask_unavailable',
    });
  });

  it('is off when the admin turns it off', async () => {
    const questions = new FakeQuestions({ kind: 'dismissed' });
    const h = harness({ questions, askUser: false });
    await h.agent.runTurn('정해줘', new AbortController().signal);
    expect(h.offered()).not.toContain('ask_user');
    expect(questions.asked).toEqual([]);
    expect(h.events.find((e) => e.type === 'tool_denied')).toMatchObject({
      reason: 'not_allowlisted',
    });
  });
});

describe('ask_user arguments and results', () => {
  it('validates the question and options', () => {
    expect(parseUserQuestion({ question: ' 고를까요? ', options: [' A ', 'B'] })).toEqual({
      question: '고를까요?',
      options: ['A', 'B'],
    });
    const bad = [
      {},
      { question: '', options: ['A', 'B'] },
      { question: 'q', options: 'A,B' },
      { question: 'q', options: ['A'] },
      { question: 'q', options: ['A', 'B', 'C', 'D', 'E', 'F', 'G'] },
      { question: 'q', options: ['A', ''] },
      { question: 'q', options: ['A', 'A'] },
      { question: 'q', options: ['A', 3] },
      { question: 'q'.repeat(501), options: ['A', 'B'] },
      { question: 'q', options: ['A', 'x'.repeat(121)] },
    ];
    for (const args of bad) expect(() => parseUserQuestion(args)).toThrow();
  });

  it('tells the model what was chosen, typed, or that nothing was answered', () => {
    expect(JSON.parse(answerText({ kind: 'choice', index: 0, text: 'A' }))).toEqual({
      answer: 'A',
      choice: 1,
    });
    expect(JSON.parse(answerText({ kind: 'text', text: '직접' }))).toEqual({
      answer: '직접',
      choice: null,
    });
    expect(answerText({ kind: 'dismissed' })).toContain('추측해서 진행하지 말고');
    expect(askUserTool.summarizeResult?.(answerText({ kind: 'dismissed' }))).toBe('답하지 않음');
  });
});
