// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  AUDIT_CHAIN_START,
  Logger,
  MemorySink,
  OtlpHttpExporter,
  RotatingFileSink,
  Telemetry,
  lastAuditHash,
  verifyAuditChain,
} from '@blackbear/telemetry';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function logDir(): string {
  const d = mkdtempSync(join(tmpdir(), 'bb-chain-'));
  dirs.push(d);
  return d;
}

/** One run of Blackbear writing audit (and diagnostic) records into `dir`. */
function run(dir: string, events: number, day = new Date(2026, 9, 27, 10)): void {
  const logger = new Logger({
    level: 'info',
    sink: new RotatingFileSink({ dir, maxBytes: 1_000_000, now: () => day }),
    lastAuditHash: lastAuditHash(dir),
  });
  for (let i = 0; i < events; i++) {
    logger.security('info', 'security.tool.allowed', { data: { tool: 'read_file', n: i } });
    logger.info('agent.turn_end', { data: { i } });
  }
}

const file = (dir: string, name = 'blackbear-2026-10-27.log'): string => join(dir, name);

describe('audit hash chain (ADR 0012)', () => {
  it('links audit records across runs and days', () => {
    const dir = logDir();
    run(dir, 3);
    run(dir, 2, new Date(2026, 9, 28, 9));
    const report = verifyAuditChain(dir);
    expect(report).toEqual({ files: 2, records: 5, startsMidChain: false, breaks: [] });
    const first = JSON.parse(readFileSync(file(dir), 'utf8').split('\n')[0] ?? '{}') as {
      prev: string;
    };
    expect(first.prev).toBe(AUDIT_CHAIN_START);
    // Diagnostic records are not part of the chain.
    expect(readFileSync(file(dir), 'utf8')).toMatch(/"agent.turn_end"(?!.*"hash")/);
  });

  it('finds an edited record and a removed one', () => {
    const dir = logDir();
    run(dir, 4);
    const lines = readFileSync(file(dir), 'utf8').trimEnd().split('\n');
    const audit = lines.filter((l) => l.includes('"security"'));
    const edited = lines.map((l) =>
      l === audit[1] ? l.replace('"read_file"', '"edit_file"') : l === audit[2] ? null : l,
    );
    writeFileSync(file(dir), `${edited.filter((l): l is string => l !== null).join('\n')}\n`);
    const report = verifyAuditChain(dir);
    expect(report.breaks.map((b) => b.problem)).toEqual(['edited', 'missing_before']);
  });

  it('accepts two processes writing at once (a fork) and a start whose older files are gone', () => {
    const dir = logDir();
    run(dir, 2);
    const start = lastAuditHash(dir);
    // Two sessions started from the same last record.
    for (const tool of ['a', 'b']) {
      const logger = new Logger({
        level: 'info',
        sink: new RotatingFileSink({
          dir,
          maxBytes: 1_000_000,
          now: () => new Date(2026, 9, 27, 11),
        }),
        lastAuditHash: start,
      });
      logger.security('info', 'security.tool.allowed', { data: { tool } });
    }
    expect(verifyAuditChain(dir).breaks).toEqual([]);

    const pruned = logDir();
    const lines = readFileSync(file(dir), 'utf8').trimEnd().split('\n');
    writeFileSync(file(pruned, 'blackbear-2026-10-28.log'), `${lines.slice(2).join('\n')}\n`);
    const report = verifyAuditChain(pruned);
    expect(report.startsMidChain).toBe(true);
    expect(report.breaks).toEqual([]);
  });

  it('forwards audit records to the collector as OTLP logs', async () => {
    const bodies: string[] = [];
    const urls: string[] = [];
    const telemetry = new Telemetry({
      exporter: new OtlpHttpExporter({
        tracesUrl: 'https://otel/v1/traces',
        metricsUrl: 'https://otel/v1/metrics',
        logsUrl: 'https://otel/v1/logs',
        serviceVersion: '0.2.0',
        fetch: ((url: string, init?: RequestInit) => {
          urls.push(url);
          bodies.push(String(init?.body));
          return Promise.resolve(new Response('', { status: 200 }));
        }) as typeof fetch,
      }),
    });
    const logger = new Logger({ level: 'info', sink: new MemorySink() });
    logger.forwardAudit((r) => telemetry.audit(r));
    logger.security('warn', 'security.tool.denied', {
      data: { tool: 'run_command', reason: 'mode' },
    });
    logger.info('not.audit');
    await telemetry.flush();
    expect(urls).toEqual(['https://otel/v1/logs']);
    const body = JSON.parse(bodies[0] ?? '{}') as {
      resourceLogs: { scopeLogs: { logRecords: Record<string, unknown>[] }[] }[];
    };
    const records = body.resourceLogs[0]?.scopeLogs[0]?.logRecords ?? [];
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      severityText: 'WARN',
      body: { stringValue: 'security.tool.denied' },
    });
    expect(JSON.stringify(records[0])).toContain(
      '"bb.audit.tool","value":{"stringValue":"run_command"}',
    );
    expect(JSON.stringify(records[0])).toContain('bb.audit.hash');
  });
});
