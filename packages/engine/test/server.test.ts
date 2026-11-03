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

  it('reports a policy refusal on initialize with its BB_ code', async () => {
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
    input.send(req(1, 'initialize'));
    input.end();
    await done;
    expect(out[0]?.error).toMatchObject({
      code: RpcError.Blackbear,
      data: { code: 'BB_POLICY_ENDPOINT_DENIED' },
    });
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
