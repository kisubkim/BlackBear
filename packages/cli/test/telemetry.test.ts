// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { main } from '../src/main.js';
import type { Io } from '@blackbear/engine';

/** Collector traffic in these tests (ADR 0011): counted, never sent anywhere. */
interface Request {
  url: string;
  body: string;
  headers: Record<string, string>;
}

let home: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'blackbear-telemetry-'));
});

function capture(env: Record<string, string> = {}) {
  let out = '';
  let err = '';
  const io: Io = {
    stdout: { write: (t: string) => (out += t) },
    stderr: { write: (t: string) => (err += t) },
    stdinIsTty: false,
    env: { BLACKBEAR_HOME: home, ...env },
    cwd: home,
  };
  return { io, out: () => out, err: () => err };
}

function deps(admin: unknown) {
  const requests: Request[] = [];
  const systemPolicyPath = join(home, 'system-policy.json');
  writeFileSync(systemPolicyPath, JSON.stringify(admin));
  const fakeFetch = ((input: string | URL | Request, init?: RequestInit) => {
    requests.push({
      url: String(input),
      body: String(init?.body ?? ''),
      headers: (init?.headers ?? {}) as Record<string, string>,
    });
    return Promise.resolve(new Response('{}', { status: 200 }));
  }) as typeof fetch;
  return { requests, deps: { systemPolicyPath, fetch: fakeFetch } };
}

function userConfig(value: unknown): string {
  const path = join(home, 'config.json');
  writeFileSync(path, JSON.stringify(value));
  return path;
}

function logText(): string {
  const dir = join(home, 'logs');
  return readdirSync(dir)
    .map((f) => readFileSync(join(dir, f), 'utf8'))
    .join('');
}

const SECRET = '사내기밀질문';
const collector = (endpoint: string) => ({
  schemaVersion: 3,
  telemetry: { otlp: { endpoint, headersEnv: { authorization: 'OTEL_TOKEN' } } },
});

describe('telemetry export (ADR 0011)', () => {
  it('sends nothing at all without a collector in the admin policy', async () => {
    const t = deps({ schemaVersion: 3, tools: { allowed: ['current_time'] } });
    const c = capture();
    expect(await main(['ask', '--mock', `지금 시간? ${SECRET}`], c.io, t.deps)).toBe(0);
    expect(t.requests).toEqual([]);
  });

  it('sends nothing when the collector breaks the network rules or the user turned it off', async () => {
    const tls = deps({
      ...collector('http://otel.corp.local:4318'),
      network: { model: { requireTls: true } },
    });
    expect(await main(['ask', '--mock', SECRET], capture().io, tls.deps)).toBe(0);
    expect(tls.requests).toEqual([]);

    const off = deps(collector('https://otel.corp.local:4318'));
    const config = userConfig({ telemetry: { export: false } });
    expect(await main(['ask', '-c', config, '--mock', SECRET], capture().io, off.deps)).toBe(0);
    expect(off.requests).toEqual([]);
  });

  it('sends spans and metrics to the admin collector, without the question', async () => {
    const t = deps(collector('https://otel.corp.local:4318'));
    const c = capture({ OTEL_TOKEN: 'Bearer abc' });
    expect(await main(['ask', '--mock', SECRET], c.io, t.deps)).toBe(0);
    expect(t.requests.map((r) => r.url)).toEqual([
      'https://otel.corp.local:4318/v1/traces',
      'https://otel.corp.local:4318/v1/metrics',
    ]);
    expect(t.requests[0]?.headers['authorization']).toBe('Bearer abc');
    expect(t.requests[0]?.body).toContain('"name":"bb.turn"');
    expect(t.requests.map((r) => r.body).join('')).not.toContain(SECRET);
    const logs = logText();
    expect(logs).toContain('security.telemetry.export_enabled');
    expect(logs).not.toContain('Bearer abc');
  });

  it('policy show and doctor report logs, the session DB and the collector', async () => {
    const t = deps(collector('https://otel.corp.local:4318'));
    const show = capture();
    expect(await main(['policy', 'show'], show.io, t.deps)).toBe(0);
    expect(show.out()).toContain('[로그·텔레메트리 - ADR 0011]');
    expect(show.out()).toContain('OTLP 수집기: https://otel.corp.local:4318');

    const doctor = capture();
    await main(['doctor', '--mock'], doctor.io, t.deps);
    expect(doctor.out()).toMatch(/\[OK\s*\] 세션 DB\s+.*아직 없음/);
    expect(doctor.out()).toMatch(/\[OK\s*\] 로그\s+.*보존 30일/);
    expect(doctor.out()).toMatch(/\[WARN\] 수집기 인증\s+.*OTEL_TOKEN/);
    expect(doctor.out()).toMatch(
      /\[OK\s*\] 텔레메트리 수집기\s+https:\/\/otel\.corp\.local:4318 연결됨/,
    );
    // The probe is an empty export.
    expect(t.requests).toEqual([
      expect.objectContaining({
        url: 'https://otel.corp.local:4318/v1/traces',
        body: '{"resourceSpans":[]}',
      }),
    ]);

    // After a saved conversation the DB is checked.
    await main(['ask', '--mock', '저장'], capture().io, t.deps);
    const again = capture();
    await main(['doctor', '--mock'], again.io, t.deps);
    expect(again.out()).toMatch(/\[OK\s*\] 세션 DB\s+.*세션 1개 · 메시지 2개/);
  });
});

describe('/status performance row', () => {
  it('summarizes the session numbers', async () => {
    const { performanceText } = await import('../src/telemetry-text.js');
    expect(
      performanceText({
        turns: 0,
        turnAvgMs: null,
        ttftAvgMs: null,
        outputRateAvg: null,
        promptTokens: 0,
        completionTokens: 0,
        toolCalls: 0,
        toolAvgMs: null,
        denials: 0,
      }),
    ).toBe('아직 끝난 턴이 없습니다');
    expect(
      performanceText({
        turns: 3,
        turnAvgMs: 12_500,
        ttftAvgMs: 860,
        outputRateAvg: 31.25,
        promptTokens: 12_000,
        completionTokens: 900,
        toolCalls: 4,
        toolAvgMs: 300,
        denials: 1,
      }).split('\n'),
    ).toEqual([
      '턴 3회 · 평균 13초 · 첫 토큰까지 평균 0.9초',
      '생성 31.3토큰/초 · 토큰 입력 12,000 / 출력 900',
      '도구 4회 · 평균 0.3초 · 거부 1회',
    ]);
  });
});
