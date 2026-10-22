// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { main } from '../src/main.js';
import type { MainDeps } from '../src/main.js';
import type { Io } from '../src/io.js';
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
    expect(c.out()).toContain('셸 실행: 비활성화');
    expect(c.out()).toContain('거부  read_file');

    const j = capture();
    expect(await main(['policy', 'show', '--json'], j.io, deps)).toBe(0);
    expect(JSON.parse(j.out())).toMatchObject({
      execution: { shell: 'disabled', untrustedTools: 'disabled' },
    });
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
