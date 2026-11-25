// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { main } from '../src/main.js';
import type { MainDeps } from '../src/main.js';
import type { Io } from '@blackbear/engine';
import { detectServer, normalizeBaseUrl } from '../src/connections.js';
import { parseCli } from '../src/args.js';
import { ConnectionManager } from '../src/connections.js';
import { createModelPort } from '../src/model-port.js';
import { createSandboxPort } from '../src/sandbox-port.js';
import { createProvider, loadRuntime } from '@blackbear/engine';
import type { GlobalOptions } from '../src/args.js';
import { Agent, Conversation, EventDispatcher } from '@blackbear/core';
import { ToolRegistry } from '@blackbear/tools';

/** A fake OpenAI-compatible server per address: its models and which of them can call tools. */
interface FakeLlm {
  models: { id: string; owned_by?: string; max_model_len?: number }[];
  tools: string[];
}

let home: string;
let config: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'blackbear-server-'));
  config = join(home, 'config.json');
});

/** Fake fetch answering like the given servers; every request is recorded. */
function fakeFetch(servers: Record<string, FakeLlm>, requests: string[]): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    requests.push(`${init?.method ?? 'GET'} ${url.href}`);
    const llm = servers[url.origin];
    if (!llm) throw new TypeError('fetch failed');
    if (url.pathname.endsWith('/models')) {
      return new Response(JSON.stringify({ object: 'list', data: llm.models }), { status: 200 });
    }
    const body = JSON.parse(String(init?.body)) as { model: string };
    if (!llm.tools.includes(body.model)) {
      return new Response(
        JSON.stringify({ error: { message: `${body.model} does not support tools` } }),
        {
          status: 400,
        },
      );
    }
    return new Response(
      JSON.stringify({ choices: [{ message: { content: 'p' }, finish_reason: 'length' }] }),
      {
        status: 200,
      },
    );
  }) as typeof fetch;
}

function run(args: string[], servers: Record<string, FakeLlm>, policy: unknown) {
  let out = '';
  let err = '';
  const requests: string[] = [];
  const fetchImpl = fakeFetch(servers, requests);
  const policyPath = join(home, 'policy.json');
  writeFileSync(policyPath, JSON.stringify(policy));
  const io: Io = {
    stdout: { write: (t: string) => (out += t) },
    stderr: { write: (t: string) => (err += t) },
    stdinIsTty: false,
    env: { BLACKBEAR_HOME: home },
    cwd: home,
  };
  const deps: MainDeps = { systemPolicyPath: policyPath, fetch: fetchImpl };
  return main(['-c', config, ...args], io, deps).then((code) => ({
    code,
    out,
    err,
    requests,
  }));
}

const VLLM = 'http://10.0.0.5:8000';
const OLLAMA = 'http://127.0.0.1:11434';
const servers: Record<string, FakeLlm> = {
  [VLLM]: {
    models: [{ id: 'qwen-coder', owned_by: 'vllm', max_model_len: 32768 }],
    tools: ['qwen-coder'],
  },
  [OLLAMA]: {
    models: [
      { id: 'qwen2.5vl:7b', owned_by: 'library' },
      { id: 'bge-m3:latest', owned_by: 'library' },
      { id: 'gemma4:12b', owned_by: 'library' },
    ],
    tools: ['gemma4:12b'],
  },
};
const policy = {
  schemaVersion: 2,
  network: { model: { allow: [{ url: `${VLLM}/v1` }, { url: `${OLLAMA}/v1` }] } },
  modelProfiles: { '*': { maxMode: 'code' } },
};
const saved = (): {
  connections: Record<string, Record<string, unknown>>;
  provider: Record<string, unknown>;
} => JSON.parse(readFileSync(config, 'utf8'));

describe('blackbear server', () => {
  it('adds a vLLM server: detects the kind, context window and tool calling, and makes it the default', async () => {
    const r = await run(['server', 'add', VLLM, '사내vllm'], servers, policy);
    expect(r.code).toBe(0);
    expect(r.out).toContain('서버 종류: vllm');
    expect(r.out).toContain('context: 32,768');
    expect(saved().connections['사내vllm']).toEqual({
      server: 'vllm',
      baseUrl: `${VLLM}/v1`,
      model: 'qwen-coder',
      toolCalling: true,
      contextTokens: 32768,
    });
    expect(saved().provider).toMatchObject({
      connection: '사내vllm',
      baseUrl: `${VLLM}/v1`,
      model: 'qwen-coder',
      server: 'vllm',
    });
  });

  it('prefers a model that can call tools and skips embedding models', async () => {
    const r = await run(['server', 'add', OLLAMA], servers, policy);
    expect(r.code).toBe(0);
    expect(saved().connections['ollama-127.0.0.1']).toMatchObject({
      server: 'ollama',
      model: 'gemma4:12b',
      toolCalling: true,
    });
    // The embedding model was never tried.
    expect(r.requests.filter((q) => q.startsWith('POST')).length).toBe(2);
  });

  it('uses the model named with model=, and refuses one the server does not have', async () => {
    const r = await run(['server', 'add', OLLAMA, 'local', 'model=qwen2.5vl:7b'], servers, policy);
    expect(r.code).toBe(0);
    expect(saved().connections['local']).toMatchObject({
      model: 'qwen2.5vl:7b',
      toolCalling: false,
    });
    // Only the named model was tried.
    expect(r.requests.filter((q) => q.startsWith('POST')).length).toBe(1);
    const missing = await run(['server', 'add', OLLAMA, 'x', 'model=nope'], servers, policy);
    expect(missing.code).not.toBe(0);
    expect(missing.err).toContain('서버에 그 모델이 없습니다: nope');
    expect(saved().connections['x']).toBeUndefined();
  });

  it('refuses an address the admin policy does not allow, without contacting it', async () => {
    const r = await run(['server', 'add', 'http://10.9.9.9:8000'], servers, policy);
    expect(r.code).toBe(3);
    expect(r.err).toContain('관리자 정책이 허용하지 않은 주소');
    expect(r.requests).toEqual([]);
    expect(existsSync(config)).toBe(false);
  });

  it('refuses a server whose models the policy does not allow', async () => {
    const strict = { ...policy, modelProfiles: { 'other-model': { maxMode: 'ask' } } };
    const r = await run(['server', 'add', VLLM], servers, strict);
    expect(r.code).toBe(3);
    expect(r.err).toContain('허용한 모델이 없습니다');
  });

  it('lists, switches and removes saved connections', async () => {
    await run(['server', 'add', VLLM, 'gpu'], servers, policy);
    await run(['server', 'add', OLLAMA, 'local'], servers, policy);
    let r = await run(['server'], servers, policy);
    expect(r.out).toMatch(/\* local .*gemma4:12b/);
    r = await run(['server', 'use', 'gpu'], servers, policy);
    expect(r.code).toBe(0);
    expect(saved().provider).toMatchObject({
      connection: 'gpu',
      model: 'qwen-coder',
      contextTokens: 32768,
    });
    // Switching back drops settings that belong to the other server.
    await run(['server', 'use', 'local'], servers, policy);
    expect(saved().provider).not.toHaveProperty('contextTokens');
    await run(['server', 'remove', 'gpu'], servers, policy);
    expect(Object.keys(saved().connections)).toEqual(['local']);
  });

  it('shows saved connections the policy no longer allows', async () => {
    await run(['server', 'add', VLLM, 'gpu'], servers, policy);
    const narrowed = { ...policy, network: { model: { allow: [{ url: `${OLLAMA}/v1` }] } } };
    const r = await run(['server', 'list', '--json'], servers, narrowed);
    const list = JSON.parse(r.out) as { name: string; denied?: string }[];
    expect(list[0]).toMatchObject({ name: 'gpu' });
    expect(list[0]?.denied).toBeDefined();
    const use = await run(['server', 'use', 'gpu'], servers, narrowed);
    expect(use.code).toBe(3);
  });

  it('keeps the API key out of the file: only the environment variable name is stored', async () => {
    const r = await run(['server', 'add', VLLM, 'gpu', 'key=VLLM_API_KEY'], servers, policy);
    expect(r.code).toBe(0);
    expect(saved().connections['gpu']).toMatchObject({ apiKeyEnv: 'VLLM_API_KEY' });
  });

  it('takes the context window from the command when the server does not report it', async () => {
    const r = await run(['server', 'add', OLLAMA, 'local', 'context=16384'], servers, policy);
    expect(r.code).toBe(0);
    expect(r.out).toContain('context: 16,384 토큰 (지정한 값)');
    expect(saved().connections['local']).toMatchObject({ contextTokens: 16384 });
    expect(saved().provider).toMatchObject({ contextTokens: 16384 });
    expect((await run(['server', 'add', OLLAMA, 'context=12'], servers, policy)).code).toBe(2);
  });

  it('rejects names with spaces or path characters', async () => {
    const r = await run(['server', 'add', VLLM, '../x'], servers, policy);
    expect(r.code).toBe(2);
  });
});

describe('server helpers', () => {
  it('detects the server kind from /models', () => {
    const url = new URL('http://h:9000/v1');
    expect(detectServer([{ id: 'a', ownedBy: 'vllm' }], url)).toBe('vllm');
    expect(detectServer([{ id: 'a', ownedBy: 'llamacpp' }], url)).toBe('llama.cpp');
    expect(detectServer([{ id: 'a', ownedBy: 'library' }], new URL('http://h:11434/v1'))).toBe(
      'ollama',
    );
    expect(detectServer([{ id: 'a' }], url)).toBe('openai-compatible');
  });

  it('adds /v1 only when no path is given', () => {
    expect(normalizeBaseUrl('http://h:8000')).toBe('http://h:8000/v1');
    expect(normalizeBaseUrl('http://h:8000/')).toBe('http://h:8000/v1');
    expect(normalizeBaseUrl('http://h/api/v1/')).toBe('http://h/api/v1');
  });

  it('parses the server subcommands', () => {
    expect(parseCli(['server'])).toMatchObject({ ok: true, command: { name: 'server-list' } });
    expect(parseCli(['server', 'add', 'http://h', 'n', 'key=K'])).toMatchObject({
      ok: true,
      command: { name: 'server-add', url: 'http://h', options: { name: 'n', apiKeyEnv: 'K' } },
    });
    expect(parseCli(['server', 'use'])).toMatchObject({ ok: false });
    expect(parseCli(['server', 'bogus'])).toMatchObject({ ok: false });
  });
});

describe('/model across saved servers', () => {
  it('lists the models of every saved server and switches servers when one is picked', async () => {
    await run(['server', 'add', VLLM, 'gpu'], servers, policy);
    await run(['server', 'add', OLLAMA, 'local'], servers, policy);
    const deps = { systemPolicyPath: join(home, 'policy.json'), fetch: fakeFetch(servers, []) };
    const io: Io = {
      stdout: { write: () => undefined },
      stderr: { write: () => undefined },
      stdinIsTty: false,
      env: { BLACKBEAR_HOME: home },
      cwd: home,
    };
    const options: GlobalOptions = {
      config,
      mock: false,
      json: false,
      continueLatest: false,
      ephemeral: true,
      all: false,
      yes: false,
    };
    const runtime = loadRuntime(options, io, deps);
    const setup = createProvider(runtime, deps);
    const agent = new Agent(new Conversation('system'), {
      provider: setup.provider,
      model: setup.model ?? '',
      tools: new ToolRegistry([]),
      policy: runtime.policy,
      events: new EventDispatcher(),
      maxIterations: 2,
      turnTimeoutMs: 5_000,
      maxContextChars: 10_000,
      workspaceRoot: home,
    });
    const port = createModelPort(runtime, agent, new ConnectionManager(runtime, agent, deps.fetch));
    const list = await port.list();
    expect(list.map((m) => `${m.id}@${m.connection}`)).toEqual(
      expect.arrayContaining(['qwen-coder@gpu', 'gemma4:12b@local', 'qwen2.5vl:7b@local']),
    );
    expect(list.find((m) => m.current)).toMatchObject({ id: 'gemma4:12b', connection: 'local' });

    expect(await port.select('qwen-coder', 'gpu')).toEqual({ ok: true });
    expect(agent.model).toBe('qwen-coder');
    expect(agent.llm.label).toContain('10.0.0.5:8000');
    expect(agent.contextUsage()).toMatchObject({ unit: 'tokens', limit: 32768 });
    expect(saved().provider).toMatchObject({ connection: 'gpu', model: 'qwen-coder' });
  });
});

describe('/sandbox settings', () => {
  it('saves choices to the user config and applies only what the admin policy allows', async () => {
    const execPolicy = {
      ...policy,
      execution: { shell: 'enabled', isolation: ['wsl', 'linux'], sandbox: { writable: ['.'] } },
    };
    const policyPath = join(home, 'policy.json');
    writeFileSync(policyPath, JSON.stringify(execPolicy));
    writeFileSync(config, JSON.stringify({ provider: { type: 'mock' } }));
    const io: Io = {
      stdout: { write: () => undefined },
      stderr: { write: () => undefined },
      stdinIsTty: false,
      env: { BLACKBEAR_HOME: home },
      cwd: home,
    };
    const options: GlobalOptions = {
      config,
      mock: true,
      json: false,
      continueLatest: false,
      ephemeral: true,
      all: false,
      yes: false,
    };
    const runtime = loadRuntime(options, io, { systemPolicyPath: policyPath });
    const agent = new Agent(new Conversation('system'), {
      provider: createProvider(runtime).provider,
      model: 'mock-echo',
      tools: new ToolRegistry([]),
      policy: runtime.policy,
      events: new EventDispatcher(),
      maxIterations: 2,
      turnTimeoutMs: 5_000,
      maxContextChars: 10_000,
      workspaceRoot: home,
    });
    const port = createSandboxPort(runtime, agent);
    // "none" is not in the admin list: saved, but not applied, with a note.
    const notes = port.set({ isolation: 'none', writable: ['src'], gitWritable: true });
    expect(notes.join('\n')).toContain('execution.isolation');
    expect(notes.join('\n')).toContain('gitWritable');
    expect(port.view()).toMatchObject({ writable: ['src'], gitWritable: false });
    expect(port.view().isolation).not.toBe('none');
    expect(JSON.parse(readFileSync(config, 'utf8')).execution).toMatchObject({
      isolation: 'none',
      sandbox: { writable: ['src'], gitWritable: true },
    });
  });
});
