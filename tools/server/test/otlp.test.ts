// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Logger, MemorySink, OtlpHttpExporter, Telemetry } from '@blackbear/telemetry';
import { setUser } from '../console/auth.mjs';
import { parseArgs, start } from '../console/console.mjs';
import { OtlpStore, deriveRecords, tokenMatches } from '../console/otlp.mjs';

const TOKEN = 'otlp-token-123';

describe('the console as OTLP collector (ADR 0036)', () => {
  let server: Server;
  let base: string;
  const dir = mkdtempSync(join(tmpdir(), 'bb-otlp-'));
  const data = join(dir, 'console');
  let cookie = '';

  beforeAll(async () => {
    await setUser(join(data, 'users.json'), 'admin', 'otlp test password');
    server = await start({
      root: join(dir, 'www'),
      data,
      port: 0,
      host: '127.0.0.1',
      blackbear: false,
      otlpToken: TOKEN,
    });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const login = await fetch(`${base}/api/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-bb-console': '1' },
      body: JSON.stringify({ user: 'admin', password: 'otlp test password' }),
    });
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  });
  afterAll(() => server.close());

  const usage = async (days = 7) =>
    (await (
      await fetch(`${base}/api/admin/usage?days=${days}`, { headers: { cookie } })
    ).json()) as {
      totals: { turns: number; errors: number; tin: number; tout: number };
      models: { model: string; turns: number }[];
      tools: { name: string; calls: number; failed: number; denied: number }[];
      versions: { version: string; n: number }[];
      audit: { event: string; n: number }[];
      tokenRequired: boolean;
    };

  it('takes what Blackbear’s own exporter sends and totals it', async () => {
    const telemetry = new Telemetry({
      exporter: new OtlpHttpExporter({
        tracesUrl: `${base}/v1/traces`,
        metricsUrl: `${base}/v1/metrics`,
        logsUrl: `${base}/v1/logs`,
        headers: { Authorization: `Bearer ${TOKEN}` },
        serviceVersion: '0.10.0',
      }),
      intervalMs: 0,
    });
    for (const status of ['completed', 'completed', 'error'] as const) {
      const turn = telemetry.startSpan('bb.turn', {
        'bb.model': 'qwen-coder',
        'bb.mode': 'manual',
        'bb.provider': 'vllm',
      });
      const tool = telemetry.startSpan('bb.tool', { 'bb.tool.name': 'read_file' }, turn);
      tool.end(status === 'error' ? 'error' : 'ok', { 'bb.tool.ok': status !== 'error' });
      telemetry.count('bb.turns', 1, { 'bb.status': status });
      turn.end(status === 'completed' ? 'ok' : 'error', {
        'bb.status': status,
        'bb.iterations': 2,
        'bb.tokens.prompt': 100,
        'bb.tokens.completion': 20,
      });
    }
    const denied = telemetry.startSpan('bb.tool', { 'bb.tool.name': 'run_command' });
    denied.end('error', { 'bb.status': 'denied', 'bb.reason': 'shell_disabled' });
    await telemetry.flush();

    const u = await usage();
    expect(u.totals).toMatchObject({ turns: 3, errors: 1, tin: 300, tout: 60 });
    expect(u.models).toEqual([expect.objectContaining({ model: 'qwen-coder', turns: 3 })]);
    expect(u.tools).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'read_file', calls: 3, failed: 1, denied: 0 }),
        expect.objectContaining({ name: 'run_command', calls: 1, failed: 0, denied: 1 }),
      ]),
    );
    expect(u.versions).toEqual([{ version: '0.10.0', n: 3 }]);
    expect(u.tokenRequired).toBe(true);
    // Small derived records only, one file per day.
    const files = readdirSync(join(data, 'telemetry'));
    expect(files.every((f) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f))).toBe(true);
  });

  it('keeps audit record names from the logs', async () => {
    const sink = new MemorySink();
    const logger = new Logger({ level: 'info', sink });
    logger.security('warn', 'security.tool.denied', { data: { tool: 'run_command' } });
    const telemetry = new Telemetry({
      exporter: new OtlpHttpExporter({
        tracesUrl: `${base}/v1/traces`,
        metricsUrl: `${base}/v1/metrics`,
        logsUrl: `${base}/v1/logs`,
        headers: { Authorization: `Bearer ${TOKEN}` },
        serviceVersion: '0.10.0',
      }),
      intervalMs: 0,
    });
    for (const r of sink.records) telemetry.audit(r);
    await telemetry.flush();
    expect((await usage()).audit).toEqual([{ event: 'security.tool.denied', n: 1 }]);
  });

  it('refuses a wrong token, protobuf and the admin totals without a login', async () => {
    const send = (headers: Record<string, string>) =>
      fetch(`${base}/v1/traces`, { method: 'POST', headers, body: '{"resourceSpans":[]}' });
    expect((await send({ 'content-type': 'application/json' })).status).toBe(401);
    expect(
      (await send({ 'content-type': 'application/json', authorization: 'Bearer nope' })).status,
    ).toBe(401);
    expect(
      (await send({ 'content-type': 'application/x-protobuf', authorization: `Bearer ${TOKEN}` }))
        .status,
    ).toBe(415);
    expect((await fetch(`${base}/v1/traces`)).status).toBe(405);
    expect((await fetch(`${base}/api/admin/usage`)).status).toBe(401);
  });

  it('can be turned off and takes its options from the command line', async () => {
    const off = await start({
      root: join(dir, 'www2'),
      data: join(dir, 'console2'),
      port: 0,
      host: '127.0.0.1',
      blackbear: false,
      otlp: false,
    });
    const url = `http://127.0.0.1:${(off.address() as AddressInfo).port}`;
    const r = await fetch(`${url}/v1/traces`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    off.close();
    expect(r.status).toBe(404);
    expect(existsSync(join(dir, 'console2', 'telemetry'))).toBe(false);
    const o = parseArgs([
      '--root',
      join(dir, 'a'),
      '--data',
      join(dir, 'b'),
      '--otlp-token-env',
      'BB_OTLP_TOKEN',
      '--otlp-days',
      '30',
    ]);
    expect(o).toMatchObject({ otlpTokenEnv: 'BB_OTLP_TOKEN', otlpDays: 30 });
    expect(parseArgs(['--root', join(dir, 'a'), '--data', join(dir, 'b'), '--no-otlp']).otlp).toBe(
      false,
    );
    expect(() =>
      parseArgs(['--root', join(dir, 'a'), '--data', join(dir, 'b'), '--otlp-days', '0']),
    ).toThrow();
  });
});

describe('OTLP store', () => {
  it('drops what is not Blackbear’s and keeps no attribute it does not know', () => {
    const span = (name: string, service = 'blackbear') => ({
      resourceSpans: [
        {
          resource: { attributes: [{ key: 'service.name', value: { stringValue: service } }] },
          scopeSpans: [
            {
              spans: [
                {
                  name,
                  startTimeUnixNano: '1000000000',
                  endTimeUnixNano: '3000000000',
                  attributes: [
                    { key: 'bb.model', value: { stringValue: 'm' } },
                    { key: 'secret.path', value: { stringValue: 'C:/Users/me/x' } },
                  ],
                },
              ],
            },
          ],
        },
      ],
    });
    expect(deriveRecords('traces', span('bb.turn', 'other'))).toEqual([]);
    expect(deriveRecords('traces', span('other.span'))).toEqual([]);
    const [turn] = deriveRecords('traces', span('bb.turn'));
    expect(turn).toMatchObject({ k: 'turn', model: 'm', ms: 2000 });
    expect(JSON.stringify(turn)).not.toContain('Users');
    expect(deriveRecords('metrics', { resourceMetrics: [] })).toEqual([]);
    expect(tokenMatches(undefined, undefined)).toBe(true);
    expect(tokenMatches('Bearer a', 'a')).toBe(true);
    expect(tokenMatches('Bearer ab', 'a')).toBe(false);
  });

  it('removes day files past the retention', () => {
    const dir = mkdtempSync(join(tmpdir(), 'bb-otlp-store-'));
    writeFileSync(join(dir, '2000-01-01.jsonl'), '{"k":"turn","t":0}\n');
    const now = Date.now();
    const store = new OtlpStore(dir, { retentionDays: 30, now: () => now });
    store.prune();
    expect(existsSync(join(dir, '2000-01-01.jsonl'))).toBe(false);
    // A PC with a far-off clock is filed under today.
    const kept = store.ingest('logs', {
      resourceLogs: [
        {
          resource: { attributes: [{ key: 'service.name', value: { stringValue: 'blackbear' } }] },
          scopeLogs: [
            {
              scope: { name: 'blackbear.audit' },
              logRecords: [{ timeUnixNano: '1000', body: { stringValue: 'security.tool.denied' } }],
            },
          ],
        },
      ],
    });
    expect(kept).toBe(1);
    const files = readdirSync(dir);
    expect(files).toHaveLength(1);
    expect(readFileSync(join(dir, files[0] ?? ''), 'utf8')).toContain('security.tool.denied');
    expect(store.summary(1).audit).toEqual([{ event: 'security.tool.denied', n: 1 }]);
  });
});
