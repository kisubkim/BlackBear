// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { main } from '../src/main.js';
import type { MainDeps } from '../src/main.js';
import type { Io } from '@blackbear/engine';
import { startFakeServer } from '../../providers/test/fake-openai-server.js';
import type { FakeServer } from '../../providers/test/fake-openai-server.js';

interface Captured {
  io: Io;
  out: () => string;
  err: () => string;
}

let home: string;
let server: FakeServer | undefined;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'blackbear-cli-'));
});
afterEach(async () => {
  await server?.close();
  server = undefined;
});

function capture(env: Record<string, string> = {}, stdinIsTty = false): Captured {
  let out = '';
  let err = '';
  return {
    io: {
      stdout: { write: (t: string) => (out += t) },
      stderr: { write: (t: string) => (err += t) },
      stdinIsTty,
      env: { BLACKBEAR_HOME: home, ...env },
      cwd: home,
    },
    out: () => out,
    err: () => err,
  };
}

function writeJson(name: string, value: unknown): string {
  const path = join(home, name);
  writeFileSync(path, JSON.stringify(value));
  return path;
}

/** Admin policy at the (test) system location; no real OS path is touched. */
function adminPolicy(value: unknown): MainDeps {
  return { systemPolicyPath: writeJson('system-policy.json', value) };
}

const noAdmin: MainDeps = { systemPolicyPath: join(tmpdir(), 'blackbear-no-such-policy.json') };

function logText(): string {
  const dir = join(home, 'logs');
  return readdirSync(dir)
    .map((f) => readFileSync(join(dir, f), 'utf8'))
    .join('');
}

describe('main: help and version', () => {
  it('prints the version', async () => {
    const c = capture();
    expect(await main(['--version'], c.io)).toBe(0);
    expect(c.out()).toMatch(/^\d+\.\d+\.\d+\n$/);
  });

  it('prints help', async () => {
    const c = capture();
    expect(await main(['--help'], c.io)).toBe(0);
    expect(c.out()).toContain('blackbear doctor');
    expect(c.out()).toContain('blackbear policy show');
  });

  it('returns exit code 2 for usage errors', async () => {
    const c = capture();
    expect(await main(['nope'], c.io)).toBe(2);
    expect(c.err()).toContain('[BB_CLI_USAGE]');
  });
});

describe('main: policy enforcement', () => {
  it('rejects every endpoint when no admin policy exists (default deny)', async () => {
    const c = capture();
    const code = await main(
      ['ask', '--base-url', 'http://127.0.0.1:8000/v1', '-m', 'm', 'hi'],
      c.io,
      noAdmin,
    );
    expect(code).toBe(3);
    expect(c.err()).toContain('[BB_POLICY_ENDPOINT_DENIED]');
  });

  it('rejects invalid endpoint URLs', async () => {
    const deps = adminPolicy({
      schemaVersion: 1,
      network: { allowedEndpoints: [{ url: 'http://127.0.0.1:8000/v1' }] },
    });
    for (const url of ['http://user:pw@127.0.0.1:8000/v1', 'ftp://127.0.0.1/v1', 'not-a-url']) {
      const c = capture();
      expect(await main(['model', 'list', '--base-url', url], c.io, deps)).toBe(3);
      expect(c.err()).toContain('[BB_POLICY_ENDPOINT_INVALID]');
      expect(c.err()).not.toContain('pw');
    }
  });

  it('rejects an endpoint that is not on the allowlist, without contacting it', async () => {
    server = await startFakeServer();
    const deps = adminPolicy({
      schemaVersion: 1,
      network: { allowedEndpoints: [{ url: 'http://10.0.0.5:8000/v1' }] },
    });
    const c = capture();
    expect(await main(['model', 'list', '--base-url', server.baseUrl], c.io, deps)).toBe(3);
    expect(server.requests).toHaveLength(0);
    expect(logText()).toContain('security.endpoint.denied');
  });

  it('rejects a model the admin did not allow', async () => {
    server = await startFakeServer();
    const deps = adminPolicy({
      schemaVersion: 1,
      network: { allowedEndpoints: [{ url: server.baseUrl }] },
      models: { allowed: ['approved-model'] },
    });
    const c = capture();
    expect(await main(['ask', '--base-url', server.baseUrl, '-m', 'other', 'hi'], c.io, deps)).toBe(
      3,
    );
    expect(c.err()).toContain('[BB_POLICY_MODEL_DENIED]');
    expect(server.requests).toHaveLength(0);
  });

  it('fails closed on an invalid admin policy', async () => {
    server = await startFakeServer();
    const deps = adminPolicy({
      schemaVersion: 1,
      network: { allowedEndpoints: [{ url: server.baseUrl }] },
      execution: { shell: 'enabled' },
    });
    const c = capture();
    expect(await main(['model', 'list', '--base-url', server.baseUrl], c.io, deps)).toBe(3);
    expect(server.requests).toHaveLength(0);
  });

  it('refuses to start on an invalid user config', async () => {
    const config = writeJson('config.json', { provider: { apiKey: 'sk-should-not-be-here' } });
    const c = capture();
    expect(await main(['config', 'show', '-c', config], c.io, noAdmin)).toBe(3);
    expect(c.err()).toContain('[BB_CONFIG_INVALID]');
    expect(c.err()).not.toContain('sk-should-not-be-here');
  });
});

describe('main: allowlisted OpenAI-compatible server (fake vLLM)', () => {
  it('lists models and chats with streaming', async () => {
    server = await startFakeServer();
    const deps = adminPolicy({
      schemaVersion: 1,
      network: { allowedEndpoints: [{ url: server.baseUrl }] },
    });
    const config = writeJson('config.json', {
      provider: { baseUrl: server.baseUrl, model: 'test-model' },
    });

    const list = capture();
    expect(await main(['model', 'list', '-c', config], list.io, deps)).toBe(0);
    expect(list.out()).toContain('* test-model');

    const chat = capture();
    expect(await main(['ask', '-c', config, '사내', '코드', '질문'], chat.io, deps)).toBe(0);
    expect(chat.out()).toBe('vLLM says: 사내 코드 질문\n');

    const log = logText();
    expect(log).toContain('security.endpoint.allowed');
    expect(log).not.toContain('사내 코드 질문');
  });

  it('doctor passes against the allowlisted server', async () => {
    server = await startFakeServer();
    const deps = adminPolicy({
      schemaVersion: 1,
      network: { allowedEndpoints: [{ url: server.baseUrl }] },
    });
    const config = writeJson('config.json', {
      provider: { baseUrl: server.baseUrl, model: 'test-model' },
    });
    const c = capture();
    expect(await main(['doctor', '-c', config], c.io, deps)).toBe(0);
    expect(c.out()).toContain('[OK  ] 서버 연결');
    expect(c.out()).toContain('실패 0건');
  });

  it('doctor reports a denied endpoint as a failure', async () => {
    const c = capture();
    expect(
      await main(['doctor', '--base-url', 'http://10.9.9.9:8000/v1', '-m', 'x'], c.io, noAdmin),
    ).toBe(1);
    expect(c.out()).toContain('[FAIL] 프로바이더');
    expect(c.out()).toContain('BB_POLICY_ENDPOINT_DENIED');
  });
});

describe('main: mock conversation and show commands', () => {
  it('chats with the mock provider without any network', async () => {
    const c = capture();
    expect(await main(['ask', '--mock', '안녕'], c.io, noAdmin)).toBe(0);
    expect(c.out()).toBe('(mock) 입력하신 내용: 안녕\n');
  });

  it('shows tool events from the mock provider when the tool is allowed', async () => {
    const deps = adminPolicy({ schemaVersion: 1, tools: { allowed: ['current_time'] } });
    const c = capture();
    expect(await main(['ask', '--mock', '지금 시간?'], c.io, deps)).toBe(0);
    expect(c.err()).toContain('[도구] current_time 실행');
    expect(c.err()).toContain('[도구] current_time 완료');
    expect(c.out()).toContain('도구 current_time 결과를 받았습니다');
  });

  it('policy show reports locks and precedence', async () => {
    const deps = adminPolicy({
      schemaVersion: 1,
      network: { allowedEndpoints: [{ url: 'http://10.0.0.5:8000/v1' }] },
    });
    const c = capture();
    expect(await main(['policy', 'show'], c.io, deps)).toBe(0);
    expect(c.out()).toContain('http://10.0.0.5:8000/v1');
    expect(c.out()).toContain('명령 실행: 꺼짐');
    expect(c.out()).toContain('거부  read_file');

    const j = capture();
    expect(await main(['policy', 'show', '--json'], j.io, deps)).toBe(0);
    expect(JSON.parse(j.out())).toMatchObject({
      execution: { shell: 'disabled', untrustedTools: 'disabled', isolation: null },
    });
  });

  it('policy check validates a file, shows each mode and gives older files in v3', async () => {
    const v2 = writeJson('old-policy.json', {
      schemaVersion: 2,
      modelProfiles: { '*': { maxMode: 'code', maxApprovalMode: 'auto-edit' } },
      tools: {
        allowed: ['read_file', 'edit_file'],
        approval: { write: 'allow' },
        approvalModes: ['manual', 'auto-edit'],
      },
    });
    const c = capture();
    expect(await main(['policy', 'check', v2], c.io, noAdmin)).toBe(0);
    expect(c.out()).toContain('유효함 (schemaVersion 2)');
    expect(c.out()).toContain('허용  편집 자동 - 읽기 자동 · 파일 쓰기 자동');
    expect(c.out()).toContain('거부  자동 - 관리자 정책이 허용하지 않음');
    expect(c.out()).toContain('--json > 새파일.json');

    const j = capture();
    expect(await main(['policy', 'check', v2, '--json'], j.io, noAdmin)).toBe(0);
    const converted = JSON.parse(j.out()) as Record<string, unknown>;
    expect(converted).toMatchObject({
      schemaVersion: 3,
      modelProfiles: { '*': { maxMode: 'auto-edit' } },
      tools: { allowed: ['read_file', 'edit_file'] },
      modes: {
        allowed: ['plan', 'manual', 'auto-edit'],
        approval: { read: 'allow', write: 'allow', commit: 'ask', execute: 'ask' },
      },
    });
    // The converted file reads back as v3 with the same meaning.
    const again = capture();
    const v3 = writeJson('new-policy.json', converted);
    expect(await main(['policy', 'check', v3], again.io, noAdmin)).toBe(0);
    expect(again.out()).toContain('유효함 (schemaVersion 3)');
    expect(again.out()).not.toContain('새파일.json');

    const bad = capture();
    const invalid = writeJson('bad-policy.json', { schemaVersion: 3, agent: { modes: ['auto'] } });
    expect(await main(['policy', 'check', invalid], bad.io, noAdmin)).toBe(1);
    expect(bad.err()).toContain('유효하지 않습니다');
    // A file without the risky combination shows no warning section.
    expect(again.out()).not.toContain('위험한 조합');
  });

  it('policy check warns about auto mode with unisolated commands (ADR 0021)', async () => {
    const risky = writeJson('risky-policy.json', {
      schemaVersion: 3,
      modelProfiles: { '*': { maxMode: 'auto' } },
      tools: { allowed: ['read_file', 'run_command'] },
      execution: { shell: 'enabled', isolation: ['none'] },
    });
    const c = capture();
    expect(await main(['policy', 'check', risky], c.io, noAdmin)).toBe(0);
    expect(c.out()).toContain('[경고 - 위험한 조합]');
    expect(c.out()).toContain('격리 없이(none)');
  });

  it('config show never prints secret values', async () => {
    const config = writeJson('config.json', { provider: { apiKeyEnv: 'VLLM_API_KEY' } });
    const c = capture({ VLLM_API_KEY: 'super-secret-value' });
    expect(await main(['config', 'show', '-c', config], c.io, noAdmin)).toBe(0);
    expect(c.out()).toContain('VLLM_API_KEY: 설정됨');
    expect(c.out()).not.toContain('super-secret-value');
  });

  it('refuses interactive mode without a TTY', async () => {
    const c = capture({}, false);
    expect(await main(['--mock'], c.io, noAdmin)).toBe(2);
    expect(c.err()).toContain('[BB_CLI_NOT_TTY]');
  });
});

describe('main: serve --stdio (ADR 0017)', () => {
  async function* lines(...messages: object[]): AsyncIterable<string> {
    for (const m of messages) yield JSON.stringify(m);
  }

  it('speaks JSON-RPC on stdout only, one message per line', async () => {
    const c = capture();
    const input = lines(
      { jsonrpc: '2.0', id: 1, method: 'initialize' },
      { jsonrpc: '2.0', id: 2, method: 'shutdown' },
    );
    expect(
      await main(['serve', '--stdio', '--mock'], c.io, { ...noAdmin, serveInput: input }),
    ).toBe(0);
    const out = c
      .out()
      .trimEnd()
      .split('\n')
      .map((l) => JSON.parse(l) as { id?: number; result?: Record<string, unknown> });
    expect(out.map((m) => m.id)).toEqual([1, 2]);
    expect(out[0]?.result).toMatchObject({ protocolVersion: 1, model: 'mock-echo' });
    expect(out[0]?.result?.['version']).toMatch(/^\d+\.\d+\.\d+$/);
    expect(c.err()).toBe('');
  });
});

describe('main: sessions (save → restart → restore)', () => {
  async function chatServer(): Promise<{ deps: MainDeps; config: string }> {
    server = await startFakeServer();
    const deps = adminPolicy({
      schemaVersion: 2,
      network: { model: { allow: [{ url: server.baseUrl }] } },
      modelProfiles: { 'test-model': {} },
    });
    const config = writeJson('config.json', {
      provider: { baseUrl: server.baseUrl, model: 'test-model' },
    });
    return { deps, config };
  }

  type Body = { messages: { role: string; content: string }[] };

  it('restores a saved conversation in a new process with --continue', async () => {
    const { deps, config } = await chatServer();
    const first = capture();
    expect(await main(['ask', '-c', config, '첫 번째 질문'], first.io, deps)).toBe(0);
    const id = /\[세션\] ([0-9a-f]{12})/.exec(first.err())?.[1];
    expect(id).toBeDefined();

    // A fresh main() call stands in for restarting the CLI.
    const second = capture();
    expect(await main(['ask', '-c', config, '--continue', '두 번째 질문'], second.io, deps)).toBe(
      0,
    );
    const sent = (server?.requests.at(-1)?.body as Body).messages.map(
      (m) => `${m.role}:${m.content}`,
    );
    expect(sent).toEqual([
      expect.stringMatching(/^system:/),
      'user:첫 번째 질문',
      'assistant:vLLM says: 첫 번째 질문',
      'user:두 번째 질문',
    ]);
    expect(second.err()).toContain(`[세션] ${id}`);

    const list = capture();
    expect(await main(['sessions', 'list', '--json'], list.io, deps)).toBe(0);
    const sessions = JSON.parse(list.out()) as {
      id: string;
      messageCount: number;
      title: string;
    }[];
    expect(sessions).toEqual([
      expect.objectContaining({ id, messageCount: 4, title: '첫 번째 질문' }),
    ]);
  });

  it('resumes by id prefix and deletes sessions', async () => {
    const { deps, config } = await chatServer();
    const first = capture();
    await main(['ask', '-c', config, 'hello'], first.io, deps);
    const id = /\[세션\] ([0-9a-f]{12})/.exec(first.err())?.[1] as string;

    const resumed = capture();
    expect(await main(['ask', '-c', config, '-r', id.slice(0, 6), 'again'], resumed.io, deps)).toBe(
      0,
    );
    expect((server?.requests.at(-1)?.body as Body).messages).toHaveLength(4);

    const del = capture();
    expect(await main(['sessions', 'delete', id], del.io, deps)).toBe(0);
    const missing = capture();
    expect(await main(['ask', '-c', config, '-r', id, 'x'], missing.io, deps)).toBe(1);
    expect(missing.err()).toContain('BB_SESSION_NOT_FOUND');
  });

  it('does not store anything with --ephemeral', async () => {
    const { deps, config } = await chatServer();
    const c = capture();
    expect(await main(['ask', '-c', config, '--ephemeral', 'secret'], c.io, deps)).toBe(0);
    expect(c.err()).not.toContain('[세션]');
    const list = capture();
    await main(['sessions', 'list', '--json'], list.io, deps);
    expect(JSON.parse(list.out())).toEqual([]);
  });

  it('refuses to store or resume when the admin disables persistence', async () => {
    server = await startFakeServer();
    const deps = adminPolicy({
      schemaVersion: 2,
      network: { model: { allow: [{ url: server.baseUrl }] } },
      modelProfiles: { '*': {} },
      session: { persistence: false },
    });
    const c = capture();
    expect(await main(['ask', '--base-url', server.baseUrl, '-m', 'm', 'hi'], c.io, deps)).toBe(0);
    expect(c.err()).not.toContain('[세션]');
    const resume = capture();
    expect(
      await main(
        ['ask', '--base-url', server.baseUrl, '-m', 'm', '--continue', 'x'],
        resume.io,
        deps,
      ),
    ).toBe(1);
    expect(resume.err()).toContain('BB_SESSION_DISABLED');
    const list = capture();
    expect(await main(['sessions', 'list'], list.io, deps)).toBe(1);
  });

  it('reports --continue without any saved session', async () => {
    const c = capture();
    expect(await main(['ask', '--mock', '--continue', 'x'], c.io, noAdmin)).toBe(1);
    expect(c.err()).toContain('이어갈 세션이 없습니다');
  });
});
