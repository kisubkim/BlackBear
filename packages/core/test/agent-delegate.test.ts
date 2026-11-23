// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { sleep } from '@blackbear/shared';
import { Logger, MemorySink } from '@blackbear/telemetry';
import { Agent, Conversation, EventDispatcher, mapLimited, serialApprovals } from '@blackbear/core';
import type { AgentEvent } from '@blackbear/core';
import type { ApprovalPort, ApprovalRequest } from '@blackbear/policy';
import type { ChatRequest, LlmProvider, MockTurn, ProviderChunk } from '@blackbear/providers';
import { ToolRegistry, builtinTools, parseDelegateTasks } from '@blackbear/tools';
import { policyFrom } from '../../policy/test/helpers.js';

const SECRET_TASK = '비밀 작업 지시 7d1e';

/**
 * A server answering the agent from a script and each sub-agent by its task
 * title (they run side by side, so their requests arrive in any order).
 */
class RoutingProvider implements LlmProvider {
  readonly id = 'route';
  readonly label = 'route';
  readonly supportsTools = true;
  readonly requests: ChatRequest[] = [];
  active = 0;
  maxActive = 0;
  private seq = 0;

  constructor(
    private readonly parent: MockTurn[],
    private readonly child: (title: string, step: number) => MockTurn,
    private readonly delayMs = 30,
  ) {}

  listModels() {
    return Promise.resolve([{ id: 'mock-echo' }]);
  }

  async *streamChat(request: ChatRequest, signal?: AbortSignal): AsyncGenerator<ProviderChunk> {
    this.requests.push(request);
    const system = request.messages[0]?.role === 'system' ? request.messages[0].content : '';
    let turn: MockTurn;
    if (system.includes('하위 작업 하나를 처리')) {
      const user = request.messages.find((m) => m.role === 'user')?.content ?? '';
      const title = /# 작업: (.+)/.exec(user)?.[1] ?? '';
      const step = request.messages.filter((m) => m.role === 'tool').length;
      turn = this.child(title, step);
      this.active++;
      this.maxActive = Math.max(this.maxActive, this.active);
      try {
        await sleep(this.delayMs, signal);
      } finally {
        this.active--;
      }
    } else {
      turn = this.parent.shift() ?? { text: '정리했습니다.' };
    }
    if (turn.text) yield { type: 'text', delta: turn.text };
    for (const c of turn.toolCalls ?? []) {
      yield {
        type: 'tool_call',
        call: { id: `call_${++this.seq}`, name: c.name, arguments: JSON.stringify(c.arguments) },
      };
    }
    yield { type: 'finish', reason: 'stop', usage: { promptTokens: 10, completionTokens: 2 } };
  }
}

const delegate = (titles: string[]): MockTurn => ({
  toolCalls: [
    {
      name: 'delegate_tasks',
      arguments: { tasks: titles.map((title) => ({ title, instructions: `${title} 조사` })) },
    },
  ],
});

const READ_TOOLS = ['current_time', 'read_file', 'list_dir', 'glob_files', 'search_text'];

function harness(options: {
  parent: MockTurn[];
  child: (title: string, step: number) => MockTurn;
  admin?: Record<string, unknown>;
  user?: Record<string, unknown>;
  allowed?: string[];
  approvals?: ApprovalPort;
  workspace?: string;
  workcopyDir?: string;
}) {
  const provider = new RoutingProvider(options.parent, options.child);
  const dispatcher = new EventDispatcher();
  const events: AgentEvent[] = [];
  dispatcher.on('*', (e) => events.push(e));
  const sink = new MemorySink();
  const agent = new Agent(new Conversation('system'), {
    provider,
    model: 'mock-echo',
    mode: 'auto',
    tools: new ToolRegistry(builtinTools()),
    policy: policyFrom(
      {
        schemaVersion: 3,
        modelProfiles: { 'mock-echo': { maxMode: 'auto' } },
        tools: {
          allowed: options.allowed ?? [...READ_TOOLS, 'edit_file', 'create_file', 'delegate_tasks'],
        },
        ...(options.admin ? { agent: options.admin } : {}),
      },
      options.user ?? {},
    ),
    ...(options.approvals ? { approvals: options.approvals } : {}),
    events: dispatcher,
    logger: new Logger({ level: 'debug', sink }),
    turnTimeoutMs: 10_000,
    maxContextChars: 100_000,
    workspaceRoot: options.workspace ?? process.cwd(),
    ...(options.workcopyDir ? { workcopyDir: options.workcopyDir } : {}),
  });
  const offered = (i = 0): string[] =>
    (provider.requests[i]?.tools ?? []).map((t: { name: string }) => t.name);
  return { agent, provider, events, sink, offered };
}

describe('delegate_tasks (ADR 0024)', () => {
  it('runs sub-agents side by side, at most maxParallel at a time, and returns their answers', async () => {
    const h = harness({
      parent: [delegate(['가', '나', '다', '라', '마'])],
      child: (title) => ({ text: `${title}의 결과` }),
      admin: { subagents: { maxParallel: 2 } },
    });
    const result = await h.agent.runTurn('모두 조사', new AbortController().signal);
    expect(result.status).toBe('completed');
    expect(h.provider.maxActive).toBe(2);
    const toolMessage = h.agent.conversation.messages.find((m) => m.role === 'tool');
    const parsed = JSON.parse(toolMessage?.content ?? '{}') as {
      results: { title: string; status: string; summary: string }[];
    };
    expect(parsed.results.map((r) => r.title)).toEqual(['가', '나', '다', '라', '마']);
    expect(parsed.results.every((r) => r.status === 'completed')).toBe(true);
    expect(parsed.results[2]?.summary).toBe('다의 결과');
    // The screen hears about every sub-agent; their token use adds to the turn.
    expect(h.events.filter((e) => e.type === 'subagent_start')).toHaveLength(5);
    expect(h.events.filter((e) => e.type === 'subagent_end')).toHaveLength(5);
    expect(result.usage?.promptTokens).toBe(10 * 2 + 10 * 5);
  });

  it('gives sub-agents read tools only, and refuses anything else they call', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'bb-delegate-'));
    writeFileSync(join(dir, 'a.txt'), '원래 내용\n');
    const h = harness({
      workspace: dir,
      parent: [delegate(['쓰기 시도'])],
      child: (_title, step) =>
        step === 0
          ? {
              toolCalls: [
                { name: 'edit_file', arguments: { path: 'a.txt', old: '원래', new: '바뀜' } },
                { name: 'create_file', arguments: { path: 'b.txt', content: 'x' } },
                {
                  name: 'delegate_tasks',
                  arguments: { tasks: [{ title: 'x', instructions: 'y' }] },
                },
                { name: 'read_file', arguments: { path: 'a.txt' } },
              ],
            }
          : { text: '읽기만 했습니다' },
    });
    await h.agent.runTurn('조사', new AbortController().signal);
    const childRequest = h.provider.requests.find((r) =>
      r.messages[0]?.content.includes('하위 작업 하나를 처리'),
    );
    const childTools = (childRequest?.tools ?? []).map((t) => t.name);
    expect(childTools).toEqual(expect.arrayContaining(['read_file', 'search_text']));
    for (const name of ['edit_file', 'create_file', 'delegate_tasks', 'ask_user', 'run_command']) {
      expect(childTools).not.toContain(name);
    }
    expect(readFileSync(join(dir, 'a.txt'), 'utf8')).toBe('원래 내용\n');
    expect(existsSync(join(dir, 'b.txt'))).toBe(false);
    // The read went through; the steps reached the screen.
    const steps = h.events.filter((e) => e.type === 'subagent_step' && e.toolName);
    expect(steps.map((e) => (e.type === 'subagent_step' ? e.toolName : ''))).toContain('read_file');
  });

  it('is offered only when the admin lists it, and the user can only lower the parallelism', async () => {
    const off = harness({
      parent: [{ text: '끝' }],
      child: () => ({ text: '' }),
      allowed: READ_TOOLS,
    });
    await off.agent.runTurn('조사', new AbortController().signal);
    expect(off.offered()).not.toContain('delegate_tasks');

    const lowered = harness({
      parent: [delegate(['가', '나', '다'])],
      child: () => ({ text: 'ok' }),
      admin: { subagents: { maxParallel: 3 } },
      user: { agent: { subagents: { maxParallel: 1 } } },
    });
    await lowered.agent.runTurn('조사', new AbortController().signal);
    expect(lowered.offered()).toContain('delegate_tasks');
    expect(lowered.provider.maxActive).toBe(1);

    const wider = policyFrom(
      { schemaVersion: 3, agent: { subagents: { maxParallel: 2 } } },
      { agent: { subagents: { maxParallel: 8 } } },
    );
    expect(wider.agent.subagents.maxParallel).toBe(2);
    expect(wider.notes.some((n) => n.detail.includes('maxParallel 8 → 2'))).toBe(true);
  });

  it('refuses more tasks than the admin allows', async () => {
    const h = harness({
      parent: [delegate(['1', '2', '3'])],
      child: () => ({ text: 'ok' }),
      admin: { subagents: { maxTasks: 2 } },
    });
    await h.agent.runTurn('조사', new AbortController().signal);
    expect(h.events.some((e) => e.type === 'subagent_start')).toBe(false);
    const toolMessage = h.agent.conversation.messages.find((m) => m.role === 'tool');
    expect(toolMessage?.content).toContain('2개까지');
    expect(() => parseDelegateTasks({ tasks: [{ title: '', instructions: 'x' }] }, 3)).toThrow();
  });

  it('stops every sub-agent when the turn is cancelled', async () => {
    const controller = new AbortController();
    const h = harness({
      parent: [delegate(['가', '나', '다'])],
      child: () => ({ toolCalls: [{ name: 'current_time', arguments: {} }] }),
    });
    setTimeout(() => controller.abort(), 120);
    const result = await h.agent.runTurn('조사', controller.signal);
    expect(result.status).toBe('cancelled');
    const ends = h.events.filter((e) => e.type === 'subagent_end');
    expect(ends.every((e) => e.type === 'subagent_end' && e.status !== 'completed')).toBe(true);
    // The conversation stays well-formed for the next turn.
    expect(h.agent.conversation.messages.at(-1)?.role).toBe('assistant');
  });

  it('stops a sub-agent at its own iteration limit without asking', async () => {
    const h = harness({
      parent: [delegate(['끝없음'])],
      child: (_t, step) => ({
        toolCalls: [{ name: 'list_dir', arguments: { path: `.${'/'.repeat(step % 2)}` } }],
      }),
      admin: { subagents: { maxIterations: 3 } },
    });
    await h.agent.runTurn('조사', new AbortController().signal);
    const end = h.events.find((e) => e.type === 'subagent_end');
    expect(end).toMatchObject({ status: 'max_iterations', iterations: 3 });
  });

  it("queues the sub-agents' approval questions one at a time, labelled with the task", async () => {
    const asked: ApprovalRequest[] = [];
    let open = 0;
    let maxOpen = 0;
    const approvals: ApprovalPort = {
      interactive: true,
      request: async (request) => {
        asked.push(request);
        open++;
        maxOpen = Math.max(maxOpen, open);
        await sleep(20);
        open--;
        return { approved: true, scope: 'once' };
      },
    };
    const h = harness({
      parent: [delegate(['하나', '둘'])],
      child: (_t, step) =>
        step === 0
          ? { toolCalls: [{ name: 'list_dir', arguments: { path: '.' } }] }
          : { text: 'ok' },
      user: { restrictions: { approval: { read: 'ask' } } },
      approvals,
    });
    await h.agent.runTurn('조사', new AbortController().signal);
    const fromChildren = asked.filter((r) => r.summary.startsWith('[하위 작업'));
    expect(fromChildren).toHaveLength(2);
    expect(fromChildren.map((r) => r.summary).sort()[0]).toContain('하위 작업 1/2: 하나');
    expect(maxOpen).toBe(1);
  });

  it('lets a write task change files in a copy, applied only through apply_changes (ADR 0026)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'bb-delegate-w-'));
    writeFileSync(join(dir, 'a.txt'), '원래 내용\n');
    const copies = mkdtempSync(join(tmpdir(), 'bb-delegate-wc-'));
    const asked: ApprovalRequest[] = [];
    let sawUntouched = false;
    const h = harness({
      workspace: dir,
      workcopyDir: copies,
      approvals: {
        interactive: true,
        request: (r) => {
          asked.push(r);
          // When the question comes, the workspace is still as it was.
          sawUntouched = readFileSync(join(dir, 'a.txt'), 'utf8') === '원래 내용\n';
          return Promise.resolve({ approved: true, scope: 'once' });
        },
      },
      parent: [
        {
          toolCalls: [
            {
              name: 'delegate_tasks',
              arguments: { tasks: [{ title: '고치기', instructions: 'a.txt 고쳐', write: true }] },
            },
          ],
        },
        { toolCalls: [{ name: 'apply_changes', arguments: { changeSet: 'cs1' } }] },
        { text: '적용했습니다' },
      ],
      child: (_title, step) =>
        step === 0
          ? { toolCalls: [{ name: 'read_file', arguments: { path: 'a.txt' } }] }
          : step === 1
            ? {
                toolCalls: [
                  {
                    name: 'edit_file',
                    arguments: { path: 'a.txt', old_string: '원래', new_string: '바뀐' },
                  },
                  { name: 'create_file', arguments: { path: 'b.txt', content: '새것\n' } },
                ],
              }
            : { text: '고쳤습니다' },
      admin: { subagents: { maxParallel: 1 } },
    });
    // manual: the workspace write (apply_changes) must ask, the copy's writes not.
    h.agent.setMode('manual');
    const result = await h.agent.runTurn('고쳐 줘', new AbortController().signal);
    expect(result.status).toBe('completed');
    const toolMessages = h.agent.conversation.messages.filter((m) => m.role === 'tool');
    const delegated = JSON.parse(toolMessages[0]?.content ?? '{}') as {
      results: { changeSet?: string; changes?: { path: string; kind: string }[] }[];
    };
    expect(delegated.results[0]?.changeSet).toBe('cs1');
    expect(delegated.results[0]?.changes?.map((c) => [c.path, c.kind])).toEqual([
      ['a.txt', 'modified'],
      ['b.txt', 'added'],
    ]);
    expect(asked.map((r) => r.tool)).toEqual(['apply_changes']);
    expect(asked[0]?.details?.lines.join('\n')).toContain('+바뀐 내용');
    expect(sawUntouched).toBe(true);
    expect(readFileSync(join(dir, 'a.txt'), 'utf8')).toBe('바뀐 내용\n');
    expect(readFileSync(join(dir, 'b.txt'), 'utf8')).toBe('새것\n');
    // The copy is gone; /undo brings the workspace back.
    expect(readdirSync(copies)).toEqual([]);
    await h.agent.changes.undoLast();
    await h.agent.changes.undoLast();
    expect(readFileSync(join(dir, 'a.txt'), 'utf8')).toBe('원래 내용\n');
    expect(existsSync(join(dir, 'b.txt'))).toBe(false);
  });

  it('runs a write task read-only, and says why, where writing cannot happen', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'bb-delegate-w-'));
    writeFileSync(join(dir, 'a.txt'), '원래 내용\n');
    const h = harness({
      workspace: dir,
      workcopyDir: mkdtempSync(join(tmpdir(), 'bb-delegate-wc-')),
      parent: [
        {
          toolCalls: [
            {
              name: 'delegate_tasks',
              arguments: { tasks: [{ title: '고치기', instructions: '고쳐', write: true }] },
            },
          ],
        },
      ],
      child: () => ({ text: '살펴봤습니다' }),
    });
    h.agent.setMode('plan');
    await h.agent.runTurn('고쳐 줘', new AbortController().signal);
    const msg = h.agent.conversation.messages.find((m) => m.role === 'tool');
    const parsed = JSON.parse(msg?.content ?? '{}') as {
      results: { summary: string; changeSet?: string }[];
    };
    expect(parsed.results[0]?.summary).toContain('읽기만 했습니다');
    expect(parsed.results[0]?.changeSet).toBeUndefined();
    const childRequest = h.provider.requests.find((r) =>
      r.messages[0]?.content.includes('하위 작업 하나를 처리'),
    );
    expect((childRequest?.tools ?? []).map((t) => t.name)).not.toContain('edit_file');
  });

  it("gives sub-agents the company's system prompt too (ADR 0030)", async () => {
    const h = harness({
      parent: [delegate(['가'])],
      child: () => ({ text: '끝' }),
      admin: { systemPrompt: '회사 지침: 한국어로 답하기' },
    });
    await h.agent.runTurn('조사', new AbortController().signal);
    const child = h.provider.requests.find((r) =>
      r.messages[0]?.content.includes('하위 작업 하나를 처리'),
    );
    expect(child?.messages[0]?.content).toContain('회사 지침: 한국어로 답하기');
  });

  it('offers apply_changes only with delegation and a writing tool', async () => {
    const h = harness({ parent: [{ text: '끝' }], child: () => ({ text: '' }) });
    await h.agent.runTurn('x', new AbortController().signal);
    expect(h.offered()).toContain('apply_changes');
    const readOnly = harness({
      parent: [{ text: '끝' }],
      child: () => ({ text: '' }),
      allowed: [...READ_TOOLS, 'delegate_tasks'],
    });
    await readOnly.agent.runTurn('x', new AbortController().signal);
    expect(readOnly.offered()).not.toContain('apply_changes');
  });

  it('keeps the task text out of the logs and the audit records', async () => {
    const h = harness({ parent: [delegate([SECRET_TASK])], child: () => ({ text: 'ok' }) });
    await h.agent.runTurn('조사', new AbortController().signal);
    const logs = JSON.stringify(h.sink.records);
    expect(logs).toContain('agent.subagent');
    expect(logs).not.toContain(SECRET_TASK);
  });
});

describe('mapLimited and serialApprovals', () => {
  it('keeps order and the limit', async () => {
    let running = 0;
    let peak = 0;
    const out = await mapLimited([5, 1, 3, 2], 2, async (n) => {
      running++;
      peak = Math.max(peak, running);
      await sleep(n * 5);
      running--;
      return n * 10;
    });
    expect(out).toEqual([50, 10, 30, 20]);
    expect(peak).toBe(2);
    expect(await mapLimited([], 3, () => Promise.resolve(1))).toEqual([]);
  });

  it('lets a failed question not block the next one', async () => {
    let n = 0;
    const port = serialApprovals({
      interactive: true,
      request: () =>
        ++n === 1 ? Promise.reject(new Error('x')) : Promise.resolve({ approved: false }),
    });
    const req = { tool: 't', category: 'read', summary: '' } as const;
    await expect(port.request(req, new AbortController().signal)).rejects.toThrow('x');
    await expect(port.request(req, new AbortController().signal)).resolves.toEqual({
      approved: false,
    });
  });
});
