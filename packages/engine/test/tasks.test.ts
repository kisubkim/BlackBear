// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { sleep } from '@blackbear/shared';
import type { ApprovalPort, ApprovalRequest } from '@blackbear/policy';
import type { ChatRequest, LlmProvider, ProviderChunk } from '@blackbear/providers';
import { TaskQueue, loadRuntime } from '@blackbear/engine';
import type { Io, TaskInfo } from '@blackbear/engine';

const SECRET = '비밀 작업 요청 4b8c';

/** Answers each request after a pause; the first call of a "look" task lists the folder. */
class SlowProvider implements LlmProvider {
  readonly id = 'slow';
  readonly label = 'slow';
  readonly supportsTools = true;
  active = 0;
  maxActive = 0;
  constructor(private readonly delayMs = 40) {}
  listModels() {
    return Promise.resolve([{ id: 'mock-echo' }]);
  }
  async *streamChat(request: ChatRequest, signal?: AbortSignal): AsyncGenerator<ProviderChunk> {
    this.active++;
    this.maxActive = Math.max(this.maxActive, this.active);
    try {
      await sleep(this.delayMs, signal);
    } finally {
      this.active--;
    }
    const user = request.messages.find((m) => m.role === 'user')?.content ?? '';
    const looked = request.messages.some((m) => m.role === 'tool');
    if (user.includes('살펴') && !looked) {
      yield {
        type: 'tool_call',
        call: { id: `c${Math.random()}`, name: 'list_dir', arguments: '{"path":"."}' },
      };
    } else {
      yield { type: 'text', delta: `답: ${user}` };
    }
    yield { type: 'finish', reason: 'stop', usage: { promptTokens: 5, completionTokens: 1 } };
  }
}

function setup(options: { agent?: object; approval?: object; user?: object } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'bb-tasks-'));
  const systemPath = join(home, 'policy.json');
  writeFileSync(
    systemPath,
    JSON.stringify({
      schemaVersion: 3,
      modelProfiles: { '*': { maxMode: 'auto' } },
      tools: { allowed: ['list_dir', 'read_file'] },
      ...(options.agent ? { agent: options.agent } : {}),
      ...(options.approval ? { modes: { approval: options.approval } } : {}),
    }),
  );
  if (options.user) writeFileSync(join(home, 'config.json'), JSON.stringify(options.user));
  const io: Io = {
    stdout: { write: () => true },
    stderr: { write: () => true },
    stdinIsTty: false,
    env: {
      BLACKBEAR_HOME: home,
      ...(options.user ? { BLACKBEAR_CONFIG: join(home, 'config.json') } : {}),
    },
    cwd: home,
  };
  const runtime = loadRuntime({ mock: true }, io, {
    systemPolicyPath: systemPath,
    version: '9.9.9',
  });
  const provider = new SlowProvider();
  const asked: ApprovalRequest[] = [];
  const approvals: ApprovalPort = {
    interactive: true,
    request: (request) => {
      asked.push(request);
      return Promise.resolve({ approved: true, scope: 'once' });
    },
  };
  const changes: [number, string, string][] = [];
  const queue = new TaskQueue({
    runtime,
    setup: () => ({ provider, model: 'mock-echo', apiKeyMissing: false }),
    approvals,
  });
  queue.onChange((t, change) => changes.push([t.id, change, t.status]));
  return { home, runtime, provider, queue, asked, changes };
}

const ended = (list: TaskInfo[]): TaskInfo[] =>
  list.filter((t) => t.status !== 'queued' && t.status !== 'running');

describe('background tasks (ADR 0025)', () => {
  it('runs at most maxParallel at a time and keeps each answer and saved session', async () => {
    const h = setup({ agent: { tasks: { maxParallel: 2 } } });
    for (const n of ['하나', '둘', '셋', '넷']) h.queue.add(`${n} 해 줘`, 'plan');
    expect(h.queue.list().map((t) => t.status)).toEqual(['running', 'running', 'queued', 'queued']);
    await h.queue.idle();
    expect(h.provider.maxActive).toBe(2);
    const list = h.queue.list();
    expect(list.every((t) => t.status === 'completed')).toBe(true);
    expect(list[2]?.answer).toBe('답: 셋 해 줘');
    expect(list.every((t) => typeof t.sessionId === 'string')).toBe(true);
    expect(h.changes.filter(([, c]) => c === 'ended')).toHaveLength(4);
  });

  it('takes a waiting task out of line, stops a running one, and stops everything at the end', async () => {
    const h = setup({ agent: { tasks: { maxParallel: 1 } } });
    const a = h.queue.add('하나 해 줘', 'plan');
    const b = h.queue.add('둘 해 줘', 'plan');
    const c = h.queue.add('셋 해 줘', 'plan');
    expect(h.queue.cancel(b.id)).toBe(true);
    expect(h.queue.get(b.id)?.status).toBe('cancelled');
    expect(h.queue.cancel(a.id)).toBe(true);
    h.queue.cancelAll();
    await h.queue.idle();
    expect(h.queue.get(a.id)?.status).toBe('cancelled');
    expect(h.queue.get(c.id)?.status).toBe('cancelled');
    expect(h.queue.cancel(a.id)).toBe(false);
  });

  it('is off when the admin sets 0, and the user can only lower the number', () => {
    const off = setup({ agent: { tasks: { maxParallel: 0 } } });
    expect(() => off.queue.add('해 줘', 'plan')).toThrow('agent.tasks.maxParallel');
    const lowered = setup({
      agent: { tasks: { maxParallel: 3 } },
      user: { agent: { tasks: { maxParallel: 1 } } },
    });
    expect(lowered.queue.maxParallel).toBe(1);
    const wider = setup({
      agent: { tasks: { maxParallel: 1 } },
      user: { agent: { tasks: { maxParallel: 5 } } },
    });
    expect(wider.queue.maxParallel).toBe(1);
    // Two by default under an admin policy.
    expect(setup().queue.maxParallel).toBe(2);
    expect(() => setup().queue.add('   ', 'plan')).toThrow('작업 내용');
  });

  it('asks its approvals with the task on them, and keeps the request out of the logs', async () => {
    const h = setup({ approval: { read: 'ask' } });
    h.queue.add(`살펴보고 ${SECRET}`, 'manual');
    await h.queue.idle();
    const [task] = h.queue.list();
    expect(task?.status).toBe('completed');
    expect(h.asked.map((r) => r.summary)[0]).toMatch(/^\[작업 #1: 살펴보고/);
    expect(task?.step).toContain('list_dir');
    expect(ended(h.queue.list())).toHaveLength(1);
    const logDir = join(h.home, 'logs');
    const logs = readdirSync(logDir)
      .map((f) => join(logDir, f))
      .filter((f) => statSync(f).isFile())
      .map((f) => readFileSync(f, 'utf8'))
      .join('\n');
    expect(logs).toContain('task.ended');
    expect(logs).not.toContain(SECRET);
  });
});
