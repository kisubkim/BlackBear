// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ErrorCode } from '@blackbear/shared';
import { Logger, MemorySink } from '@blackbear/telemetry';
import {
  ALTERNATE_ROUNDS,
  Agent,
  Conversation,
  EventDispatcher,
  FAILURE_LIMIT,
  REPEAT_LIMIT,
} from '@blackbear/core';
import type { AgentEvent } from '@blackbear/core';
import { MockProvider } from '@blackbear/providers';
import type { MockTurn } from '@blackbear/providers';
import { ToolRegistry, builtinTools } from '@blackbear/tools';
import type { UserAnswer, UserQuestion, UserQuestionPort } from '@blackbear/tools';
import { policyFrom } from '../../policy/test/helpers.js';

type Args = Record<string, unknown>;
const call = (name: string, args: Args): MockTurn => ({
  toolCalls: [{ name, arguments: args }],
});
const read = (path: string, extra: Args = {}): MockTurn => call('read_file', { path, ...extra });
const done: MockTurn = { text: '끝' };

class Answers implements UserQuestionPort {
  readonly asked: UserQuestion[] = [];
  constructor(private readonly answers: UserAnswer[]) {}
  ask(question: UserQuestion): Promise<UserAnswer> {
    this.asked.push(question);
    return Promise.resolve(this.answers.shift() ?? { kind: 'dismissed' });
  }
}

function harness(script: MockTurn[], questions?: UserQuestionPort) {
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
    // No agent.maxIterations: model calls are not counted (ADR 0020).
    policy: policyFrom({
      schemaVersion: 3,
      modelProfiles: { 'mock-echo': { maxMode: 'auto' } },
      tools: { allowed: ['read_file', 'list_dir', 'create_file'] },
    }),
    mode: 'auto',
    ...(questions ? { questions } : {}),
    events: dispatcher,
    logger: new Logger({ level: 'debug', sink }),
    turnTimeoutMs: 10_000,
    maxContextChars: 1_000_000,
    workspaceRoot: workspace,
  });
  const ran = () => events.filter((e) => e.type === 'tool_result').length;
  return { agent, events, sink, ran };
}

describe('no-progress detection (ADR 0020)', () => {
  it('stops when the same call keeps giving the same result, warning the model first', async () => {
    expect(REPEAT_LIMIT).toBe(4);
    // Argument order does not hide a repeat.
    const reordered = call('read_file', { startLine: 1, path: 'a.txt' });
    const same = read('a.txt', { startLine: 1 });
    const h = harness([same, reordered, same, reordered, done]);
    const result = await h.agent.runTurn('읽어');
    expect(h.ran()).toBe(4);
    expect(result.status).toBe('stuck');
    expect(result.error?.code).toBe(ErrorCode.AgentRepeatedCalls);
    expect(result.error?.message).toContain('같은 결과를 4번');
    // The third identical result carried a warning to the model.
    const toolMessages = h.agent.conversation.messages.filter((m) => m.role === 'tool');
    expect(toolMessages[2]?.content).toContain('[흑곰]');
    expect(toolMessages[1]?.content).not.toContain('[흑곰]');
    expect(JSON.stringify(h.sink.records)).toContain('agent.stuck');
  });

  it('does not count different calls: a long run of different reads finishes', async () => {
    const script = [
      ...Array.from({ length: 60 }, (_, i) =>
        read(i % 2 === 0 ? 'a.txt' : 'b.txt', { startLine: i + 1 }),
      ),
      done,
    ];
    const h = harness(script);
    const result = await h.agent.runTurn('여러 번 읽어');
    expect(result.status).toBe('completed');
    expect(h.ran()).toBe(60);
    // Nobody set a limit: the progress events say so.
    const first = h.events.find((e) => e.type === 'iteration_start');
    expect(first).toMatchObject({ maxIterations: null });
  });

  it('treats the same call with a new result as progress', async () => {
    const script: MockTurn[] = [];
    for (let i = 0; i < 5; i++) {
      script.push(call('list_dir', {}), call('create_file', { path: `n${i}.txt`, content: 'x\n' }));
    }
    script.push(call('list_dir', {}), done);
    const h = harness(script);
    const result = await h.agent.runTurn('목록 보고 만들기 반복');
    expect(result.status).toBe('completed');
  });

  it('stops two calls that alternate with the same results', async () => {
    const script = [
      ...Array.from({ length: ALTERNATE_ROUNDS * 2 }, (_, i) =>
        read(i % 2 === 0 ? 'a.txt' : 'b.txt'),
      ),
      done,
    ];
    const h = harness(script);
    const result = await h.agent.runTurn('번갈아 읽어');
    expect(result.status).toBe('stuck');
    expect(result.error?.message).toContain('번갈아');
    expect(h.ran()).toBe(ALTERNATE_ROUNDS * 2);
  });

  it('asks after a run of failures, and stops when nobody can say to go on', async () => {
    const missing = Array.from({ length: FAILURE_LIMIT }, (_, i) => read(`없음${i}.txt`));
    const stopped = harness([...missing, done]);
    const result = await stopped.agent.runTurn('없는 파일 읽어');
    expect(result.status).toBe('stuck');
    expect(result.error?.code).toBe(ErrorCode.AgentConsecutiveFailures);

    const questions = new Answers([{ kind: 'choice', index: 0, text: '' }]);
    const asked = harness([...missing, read('a.txt'), done], questions);
    const goOn = await asked.agent.runTurn('없는 파일 읽어');
    expect(questions.asked[0]?.question).toContain(`연속 ${FAILURE_LIMIT}번`);
    expect(goOn.status).toBe('completed');
  });

  it('asks instead of stopping when someone can answer, and counts again after "go on"', async () => {
    const same = read('a.txt');
    // Four identical results → asked; "go on" starts counting over, so four more → asked again.
    const script = [same, same, same, same, same, same, same, same, done];
    const goOn: UserAnswer = { kind: 'choice', index: 0, text: '' };
    const questions = new Answers([goOn, { kind: 'dismissed' }]);
    const h = harness(script, questions);
    const result = await h.agent.runTurn('읽어');
    expect(questions.asked).toHaveLength(2);
    expect(questions.asked[0]).toEqual({
      question:
        '작업에 진전이 없어 보입니다: read_file을(를) 같은 인자로 불러 같은 결과를 4번 받았습니다. 계속할까요?',
      options: ['계속 진행', '여기서 멈추기'],
    });
    expect(h.ran()).toBe(8);
    // Closing the second question ends the turn.
    expect(result.status).toBe('stuck');
  });

  it('goes on to the end when the person keeps saying so', async () => {
    const same = read('a.txt');
    const goOn: UserAnswer = { kind: 'choice', index: 0, text: '' };
    const questions = new Answers([goOn]);
    const h = harness([same, same, same, same, read('b.txt'), done], questions);
    const result = await h.agent.runTurn('읽어');
    expect(questions.asked).toHaveLength(1);
    expect(result.status).toBe('completed');
  });
});

describe('waiting for a person does not count against the time limit', () => {
  it('lets an approval take longer than the whole turn time limit', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'bb-wait-'));
    const approvals = {
      interactive: true,
      request: () =>
        new Promise<{ approved: true; scope: 'once' }>((resolve) =>
          setTimeout(() => resolve({ approved: true, scope: 'once' }), 400),
        ),
    };
    const agent = new Agent(new Conversation('system'), {
      provider: new MockProvider({
        script: [call('create_file', { path: 'x.txt', content: 'x\n' }), done],
      }),
      model: 'mock-echo',
      tools: new ToolRegistry(builtinTools()),
      policy: policyFrom({
        schemaVersion: 3,
        modelProfiles: { 'mock-echo': { maxMode: 'auto' } },
        tools: { allowed: ['create_file'] },
        modes: { approval: { write: 'ask' } },
      }),
      mode: 'manual',
      approvals,
      events: new EventDispatcher(),
      // Shorter than the time the person takes to answer.
      turnTimeoutMs: 200,
      maxContextChars: 100_000,
      workspaceRoot: workspace,
    });
    const result = await agent.runTurn('파일 만들어');
    expect(result.status).toBe('completed');
  });
});
