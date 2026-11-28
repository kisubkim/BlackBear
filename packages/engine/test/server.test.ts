// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MockProvider } from '@blackbear/providers';
import type { MockTurn } from '@blackbear/providers';
import { PROTOCOL_VERSION, RpcError, loadRuntime, serve } from '@blackbear/engine';
import type { Io, Runtime } from '@blackbear/engine';

const SECRET_PROMPT = '비밀 프롬프트 내용 7c1f';

/** Lines pushed by the test, read by the server as its stdin. */
class Input implements AsyncIterable<string> {
  private readonly queue: string[] = [];
  private wake: (() => void) | undefined;
  private ended = false;

  send(message: object | string): void {
    this.queue.push(typeof message === 'string' ? message : JSON.stringify(message));
    this.wake?.();
  }

  end(): void {
    this.ended = true;
    this.wake?.();
  }

  async *[Symbol.asyncIterator](): AsyncIterator<string> {
    for (;;) {
      const next = this.queue.shift();
      if (next !== undefined) {
        yield next;
        continue;
      }
      if (this.ended) return;
      await new Promise<void>((resolve) => (this.wake = resolve));
      this.wake = undefined;
    }
  }
}

interface Out {
  jsonrpc: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
  error?: { code: number; message: string; data?: Record<string, unknown> };
}

function setup(policy: object = {}, script?: MockTurn[]) {
  const home = mkdtempSync(join(tmpdir(), 'bb-serve-'));
  const systemPath = join(home, 'policy.json');
  writeFileSync(
    systemPath,
    JSON.stringify({ schemaVersion: 3, modelProfiles: { '*': { maxMode: 'auto' } }, ...policy }),
  );
  const io: Io = {
    stdout: { write: () => true },
    stderr: { write: () => true },
    stdinIsTty: false,
    env: { BLACKBEAR_HOME: home },
    cwd: home,
  };
  const runtime: Runtime = loadRuntime({ mock: true }, io, {
    systemPolicyPath: systemPath,
    version: '9.9.9',
  });
  const input = new Input();
  const out: Out[] = [];
  const done = serve({
    runtime,
    input,
    write: (line) => out.push(JSON.parse(line) as Out),
    ...(script
      ? {
          provider: {
            provider: new MockProvider({ script }),
            model: 'mock-echo',
            apiKeyMissing: false,
          },
        }
      : {}),
  });
  const waitFor = async (match: (m: Out) => boolean): Promise<Out> => {
    for (let i = 0; i < 400; i++) {
      const found = out.find(match);
      if (found) return found;
      await new Promise((r) => setTimeout(r, 5));
    }
    throw new Error(`no message: ${JSON.stringify(out)}`);
  };
  const response = (id: number | string) => waitFor((m) => m.id === id && m.method === undefined);
  return { home, input, out, done, waitFor, response };
}

const req = (id: number, method: string, params: object = {}) => ({
  jsonrpc: '2.0',
  id,
  method,
  params,
});

const WRITE_POLICY = {
  tools: { allowed: ['create_file'] },
  modes: { allowed: ['manual'], approval: { write: 'ask' } },
};
const createFile: MockTurn[] = [
  { toolCalls: [{ name: 'create_file', arguments: { path: 'a.txt', content: 'hi' } }] },
  { text: '끝났습니다' },
];

describe('serve --stdio (ADR 0017)', () => {
  it('initializes, streams a turn as events and answers with the result', async () => {
    const s = setup();
    s.input.send(req(1, 'initialize', { protocolVersion: 1 }));
    const init = await s.response(1);
    expect(init.result).toMatchObject({
      protocolVersion: PROTOCOL_VERSION,
      version: '9.9.9',
      model: 'mock-echo',
      exec: null,
    });
    s.input.send(req(2, 'prompt', { text: '안녕' }));
    const done = await s.response(2);
    expect(done.result).toMatchObject({ status: 'completed' });
    expect(String(done.result?.['text'])).toContain('안녕');
    const types = s.out.filter((m) => m.method === 'event').map((m) => m.params?.['type']);
    expect(types).toContain('turn_start');
    expect(types).toContain('assistant_delta');
    expect(types.at(-1)).toBe('turn_end');
    s.input.end();
    expect(await s.done).toBe(0);
  });

  it('asks the client before a write and applies it only when approved', async () => {
    const s = setup(WRITE_POLICY, createFile);
    s.input.send(req(1, 'initialize'));
    await s.response(1);
    s.input.send(req(2, 'prompt', { text: '파일 만들어' }));
    const ask = await s.waitFor((m) => m.method === 'approval');
    expect(ask.params?.['request']).toMatchObject({ tool: 'create_file', category: 'write' });
    s.input.send({ jsonrpc: '2.0', id: ask.id, result: { approved: true, scope: 'once' } });
    expect((await s.response(2)).result).toMatchObject({ status: 'completed' });
    expect(readFileSync(join(s.home, 'a.txt'), 'utf8')).toBe('hi');
    s.input.end();
    await s.done;
  });

  it('refuses a write when the client says no or answers with an error', async () => {
    for (const answer of [{ result: { approved: false } }, { error: { code: 1, message: 'x' } }]) {
      const s = setup(WRITE_POLICY, createFile);
      s.input.send(req(1, 'initialize'));
      await s.response(1);
      s.input.send(req(2, 'prompt', { text: '파일 만들어' }));
      const ask = await s.waitFor((m) => m.method === 'approval');
      s.input.send({ jsonrpc: '2.0', id: ask.id, ...answer });
      await s.response(2);
      expect(existsSync(join(s.home, 'a.txt'))).toBe(false);
      expect(s.out.some((m) => m.method === 'event' && m.params?.['type'] === 'tool_denied')).toBe(
        true,
      );
      s.input.end();
      await s.done;
    }
  });

  it('cancels the open turn and its question, and ends with the input', async () => {
    const s = setup(WRITE_POLICY, createFile);
    s.input.send(req(1, 'initialize'));
    await s.response(1);
    s.input.send(req(2, 'prompt', { text: '파일 만들어' }));
    const ask = await s.waitFor((m) => m.method === 'approval');
    s.input.send({ jsonrpc: '2.0', method: 'cancel' });
    await s.waitFor((m) => m.method === 'approvalCancelled' && m.params?.['id'] === ask.id);
    expect((await s.response(2)).result).toMatchObject({ status: 'cancelled' });
    expect(existsSync(join(s.home, 'a.txt'))).toBe(false);
    s.input.end();
    expect(await s.done).toBe(0);
  });

  it('keeps modes within the admin policy', async () => {
    const s = setup({ modes: { allowed: ['plan', 'manual'] } });
    s.input.send(req(1, 'initialize'));
    await s.response(1);
    s.input.send(req(2, 'setMode', { mode: 'auto' }));
    const mode = (await s.response(2)).result?.['mode'];
    expect(['plan', 'manual']).toContain(mode);
    s.input.send(req(3, 'setMode', { mode: 'nonsense' }));
    expect((await s.response(3)).error?.code).toBe(RpcError.InvalidParams);
    s.input.end();
    await s.done;
  });

  it('answers protocol errors without stopping', async () => {
    const s = setup();
    s.input.send('{ not json');
    s.input.send(req(1, 'prompt', { text: '안녕' }));
    s.input.send(req(2, 'initialize'));
    s.input.send(req(3, 'nope'));
    s.input.send(req(4, 'prompt', { text: '  ' }));
    await s.response(4);
    expect(s.out[0]?.error?.code).toBe(RpcError.ParseError);
    expect((await s.response(1)).error?.code).toBe(RpcError.NotInitialized);
    expect((await s.response(3)).error?.code).toBe(RpcError.MethodNotFound);
    expect((await s.response(4)).error?.code).toBe(RpcError.InvalidParams);
    s.input.send(req(5, 'shutdown'));
    await s.response(5);
    expect(await s.done).toBe(0);
  });

  it('starts on a refused server and answers with why and what to do', async () => {
    const home = mkdtempSync(join(tmpdir(), 'bb-serve-'));
    const config = join(home, 'config.json');
    writeFileSync(
      config,
      JSON.stringify({ provider: { baseUrl: 'http://10.9.9.9:8000/v1', model: 'm' } }),
    );
    const io: Io = {
      stdout: { write: () => true },
      stderr: { write: () => true },
      stdinIsTty: false,
      env: { BLACKBEAR_HOME: home },
      cwd: home,
    };
    const runtime = loadRuntime({ config }, io, { systemPolicyPath: join(home, 'none.json') });
    const input = new Input();
    const out: Out[] = [];
    const done = serve({ runtime, input, write: (l) => out.push(JSON.parse(l) as Out) });
    // The editor's window opens (a PC without any policy must still learn about personal mode).
    input.send(req(1, 'initialize'));
    input.send(req(2, 'prompt', { text: '안녕' }));
    for (let i = 0; i < 100 && !out.some((m) => m.id === 2); i++) {
      await new Promise((r) => setTimeout(r, 20));
    }
    input.end();
    await done;
    expect(out.find((m) => m.id === 1)?.result).toMatchObject({ model: '(서버 없음)' });
    expect(out.find((m) => m.id === 2)?.result).toMatchObject({ status: 'error' });
    // The error event of the turn carries the guidance the editor shows.
    const all = JSON.stringify(out);
    expect(all).toContain('http://10.9.9.9:8000/v1');
    expect(all).toContain('personal on');
  });

  it('offers server and model settings only with a settings port (ADR 0042)', async () => {
    const s = setup();
    s.input.send(req(1, 'initialize'));
    const init = await s.response(1);
    expect(init.result?.['features']).not.toContain('settings');
    s.input.send(req(2, 'servers'));
    expect((await s.response(2)).error).toMatchObject({ code: RpcError.MethodNotFound });
    s.input.end();
    await s.done;
  });

  it('logs no prompt text', async () => {
    const s = setup();
    s.input.send(req(1, 'initialize'));
    await s.response(1);
    s.input.send(req(2, 'prompt', { text: SECRET_PROMPT }));
    await s.response(2);
    s.input.end();
    await s.done;
    const dir = join(s.home, 'logs');
    const logs = readdirSync(dir)
      .map((f) => readFileSync(join(dir, f), 'utf8'))
      .join('');
    expect(logs).toContain('serve.initialized');
    expect(logs).not.toContain(SECRET_PROMPT);
  });
});

describe('serve --stdio additions: questions and saved conversations', () => {
  const asks: MockTurn[] = [
    {
      toolCalls: [
        { name: 'ask_user', arguments: { question: '어느 쪽?', options: ['왼쪽', '오른쪽'] } },
      ],
    },
    { text: '알겠습니다' },
  ];
  const toolResult = (s: ReturnType<typeof setup>) =>
    s.out.find((m) => m.method === 'event' && m.params?.['type'] === 'tool_result')?.params;

  it('sends questions to a client that can show them and passes the chosen option on', async () => {
    const s = setup({}, asks);
    s.input.send(req(1, 'initialize', { capabilities: { questions: true } }));
    expect((await s.response(1)).result?.['features']).toEqual([
      'questions',
      'sessions',
      'research',
      'subagents',
      'panels',
    ]);
    s.input.send(req(2, 'prompt', { text: '골라' }));
    const q = await s.waitFor((m) => m.method === 'question');
    expect(String(q.id)).toMatch(/^bbq-/);
    expect(q.params).toEqual({ question: '어느 쪽?', options: ['왼쪽', '오른쪽'] });
    s.input.send({ jsonrpc: '2.0', id: q.id, result: { kind: 'choice', index: 1 } });
    expect((await s.response(2)).result).toMatchObject({ status: 'completed' });
    expect(toolResult(s)).toMatchObject({ toolName: 'ask_user', summary: '답: 오른쪽' });
    s.input.end();
    await s.done;
  });

  it('treats a typed answer as text and anything else as no answer', async () => {
    const cases: [object, string][] = [
      [{ result: { kind: 'text', text: '  가운데  ' } }, '답: 가운데'],
      [{ result: { kind: 'choice', index: 7 } }, '답하지 않음'],
      [{ result: { kind: 'text', text: '' } }, '답하지 않음'],
      [{ error: { code: 1, message: 'x' } }, '답하지 않음'],
    ];
    for (const [answer, shown] of cases) {
      const s = setup({}, asks);
      s.input.send(req(1, 'initialize', { capabilities: { questions: true } }));
      await s.response(1);
      s.input.send(req(2, 'prompt', { text: '골라' }));
      const q = await s.waitFor((m) => m.method === 'question');
      s.input.send({ jsonrpc: '2.0', id: q.id, ...answer });
      await s.response(2);
      expect(toolResult(s)?.['summary']).toBe(shown);
      s.input.end();
      await s.done;
    }
  });

  it('closes an open question when the turn is cancelled', async () => {
    const s = setup({}, asks);
    s.input.send(req(1, 'initialize', { capabilities: { questions: true } }));
    await s.response(1);
    s.input.send(req(2, 'prompt', { text: '골라' }));
    const q = await s.waitFor((m) => m.method === 'question');
    s.input.send({ jsonrpc: '2.0', method: 'cancel' });
    await s.waitFor((m) => m.method === 'questionCancelled' && m.params?.['id'] === q.id);
    expect((await s.response(2)).result).toMatchObject({ status: 'cancelled' });
    s.input.end();
    await s.done;
  });

  it('does not offer questions to a client that did not ask for them', async () => {
    const s = setup({}, asks);
    s.input.send(req(1, 'initialize'));
    await s.response(1);
    s.input.send(req(2, 'prompt', { text: '골라' }));
    await s.response(2);
    expect(s.out.some((m) => m.method === 'question')).toBe(false);
    const denied = s.out.find((m) => m.method === 'event' && m.params?.['type'] === 'tool_denied');
    expect(denied?.params).toMatchObject({ toolName: 'ask_user', reason: 'ask_unavailable' });
    s.input.end();
    await s.done;
  });

  it('lists saved conversations and resumes one with its messages', async () => {
    const s = setup();
    s.input.send(req(1, 'initialize'));
    await s.response(1);
    s.input.send(req(2, 'prompt', { text: '첫 대화' }));
    const first = (await s.response(2)).result?.['sessionId'];
    s.input.send(req(3, 'newSession'));
    await s.response(3);
    s.input.send(req(4, 'prompt', { text: '두 번째 대화' }));
    await s.response(4);
    s.input.send(req(5, 'sessions'));
    const list = (await s.response(5)).result as {
      persistence: boolean;
      sessions: { id: string; current: boolean; messageCount: number; updatedAt: string }[];
    };
    expect(list.persistence).toBe(true);
    expect(list.sessions).toHaveLength(2);
    expect(list.sessions.filter((x) => x.current)).toHaveLength(1);
    expect(Number.isNaN(Date.parse(list.sessions[0]!.updatedAt))).toBe(false);
    s.input.send(req(6, 'resume', { id: first }));
    const resumed = (await s.response(6)).result as {
      sessionId: string;
      messages: { role: string; text: string }[];
    };
    expect(resumed.sessionId).toBe(first);
    expect(resumed.messages[0]).toEqual({ role: 'user', text: '첫 대화' });
    expect(resumed.messages[1]?.role).toBe('assistant');
    s.input.send(req(7, 'resume', { id: 'nope-nope' }));
    expect((await s.response(7)).error?.code).toBe(RpcError.Blackbear);
    s.input.send(req(8, 'resume', {}));
    expect((await s.response(8)).error?.code).toBe(RpcError.InvalidParams);
    s.input.end();
    await s.done;
  });

  it('starts a new conversation across research mode and reopens sessions in their kind (ADR 0021 §8)', async () => {
    const s = setup({
      tools: { allowed: ['read_file', 'web_search'] },
      web: { search: { url: 'http://127.0.0.1:9' } },
    });
    s.input.send(req(1, 'initialize'));
    expect((await s.response(1)).result?.['modes']).toContain('research');
    s.input.send(req(2, 'prompt', { text: '작업 대화' }));
    const work = (await s.response(2)).result?.['sessionId'];
    s.input.send(req(3, 'setMode', { mode: 'research' }));
    const toResearch = (await s.response(3)).result;
    expect(toResearch).toMatchObject({
      mode: 'research',
      conversationReset: true,
      sessionId: null,
    });
    s.input.send(req(4, 'prompt', { text: '조사 대화' }));
    const research = (await s.response(4)).result?.['sessionId'];
    expect(research).not.toBe(work);
    // A workspace session opened from research mode comes back in Plan.
    s.input.send(req(5, 'resume', { id: work }));
    expect((await s.response(5)).result).toMatchObject({ mode: 'plan', sessionId: work });
    // And a research session comes back in research mode.
    s.input.send(req(6, 'resume', { id: research }));
    expect((await s.response(6)).result).toMatchObject({ mode: 'research', sessionId: research });
    // Between workspace modes nothing is reset.
    s.input.send(req(7, 'setMode', { mode: 'manual' }));
    await s.response(7);
    s.input.send(req(8, 'prompt', { text: '다시 작업' }));
    await s.response(8);
    s.input.send(req(9, 'setMode', { mode: 'plan' }));
    expect((await s.response(9)).result?.['conversationReset']).toBe(false);
    s.input.end();
    await s.done;
  });

  it('does not offer research mode without a search server', async () => {
    const s = setup();
    s.input.send(req(1, 'initialize'));
    expect((await s.response(1)).result?.['modes']).not.toContain('research');
    s.input.send(req(2, 'setMode', { mode: 'research' }));
    expect((await s.response(2)).result?.['mode']).toBe('plan');
    s.input.end();
    await s.done;
  });
});
