// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { describe, expect, it } from 'vitest';
import { OtlpHttpExporter, Telemetry } from '@blackbear/telemetry';
import type { TelemetryBatch } from '@blackbear/telemetry';

interface Sent {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

function fakeFetch(status = 200, fail?: Error) {
  const sent: Sent[] = [];
  const impl = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    if (fail) return Promise.reject(fail);
    sent.push({
      url: String(input),
      headers: init?.headers as Record<string, string>,
      body: JSON.parse(String(init?.body)) as Record<string, unknown>,
    });
    return Promise.resolve(new Response('', { status }));
  };
  return { sent, fetch: impl as typeof fetch };
}

function batch(): TelemetryBatch {
  let now = 1_700_000_000_000;
  const t = new Telemetry({
    now: () => now,
    exporter: { export: () => Promise.resolve({ ok: true }) },
  });
  const span = t.startSpan('bb.turn', { 'bb.model': 'gemma4:12b' });
  now += 250;
  span.end('error', { 'bb.iterations': 2, 'bb.tool.ok': false });
  t.count('bb.llm.tokens', 42, { 'bb.token.type': 'completion' });
  t.record('bb.turn.duration', 250);
  return { startMs: 1_700_000_000_000, timeMs: now, spans: [], metrics: t.metrics(), logs: [] };
}

const options = {
  tracesUrl: 'https://otel.corp.local:4318/v1/traces',
  metricsUrl: 'https://otel.corp.local:4318/v1/metrics',
  headers: { authorization: 'Bearer t0ken' },
  serviceVersion: '0.1.0',
};

describe('OTLP/HTTP JSON exporter (ADR 0011)', () => {
  it('posts spans and metrics in the OTLP JSON encoding', async () => {
    const { sent, fetch } = fakeFetch();
    let now = 1_700_000_000_000;
    const exporter = new OtlpHttpExporter({ ...options, fetch });
    const t = new Telemetry({ exporter, now: () => now });
    const span = t.startSpan('bb.turn', { 'bb.model': 'gemma4:12b' });
    now += 250;
    span.end('error', { 'bb.iterations': 2, 'bb.tool.ok': false });
    t.count('bb.llm.tokens', 42, { 'bb.token.type': 'completion' });
    t.record('bb.turn.duration', 250);
    await t.flush();

    expect(sent.map((s) => s.url)).toEqual([options.tracesUrl, options.metricsUrl]);
    expect(sent[0]?.headers).toMatchObject({
      'content-type': 'application/json',
      authorization: 'Bearer t0ken',
    });
    const traces = sent[0]?.body as {
      resourceSpans: {
        resource: { attributes: unknown[] };
        scopeSpans: { spans: Record<string, unknown>[] }[];
      }[];
    };
    expect(traces.resourceSpans[0]?.resource.attributes).toEqual([
      { key: 'service.name', value: { stringValue: 'blackbear' } },
      { key: 'service.version', value: { stringValue: '0.1.0' } },
    ]);
    const s = traces.resourceSpans[0]?.scopeSpans[0]?.spans[0];
    expect(s).toMatchObject({
      name: 'bb.turn',
      kind: 1,
      startTimeUnixNano: '1700000000000000000',
      endTimeUnixNano: '1700000000250000000',
      status: { code: 2 },
    });
    expect(s?.['traceId']).toMatch(/^[0-9a-f]{32}$/);
    expect(s?.['attributes']).toEqual([
      { key: 'bb.model', value: { stringValue: 'gemma4:12b' } },
      { key: 'bb.iterations', value: { intValue: '2' } },
      { key: 'bb.tool.ok', value: { boolValue: false } },
    ]);

    const metrics = JSON.stringify(sent[1]?.body);
    expect(metrics).toContain(
      '"sum":{"aggregationTemporality":2,"isMonotonic":true,"dataPoints":[{"attributes":[{"key":"bb.token.type","value":{"stringValue":"completion"}}]',
    );
    expect(metrics).toContain('"asInt":"42"');
    expect(metrics).toContain('"histogram":{"aggregationTemporality":2');
    expect(metrics).toContain('"count":"1","sum":250,"min":250,"max":250');
  });

  it('reports HTTP and network failures by code only', async () => {
    const http = new OtlpHttpExporter({ ...options, fetch: fakeFetch(503).fetch });
    expect(await http.export(batch(), AbortSignal.timeout(1_000))).toEqual({
      ok: false,
      status: 503,
      error: 'http',
    });
    const down = new OtlpHttpExporter({
      ...options,
      fetch: fakeFetch(200, new TypeError('fetch failed: secret detail')).fetch,
    });
    expect(await down.export(batch(), AbortSignal.timeout(1_000))).toEqual({
      ok: false,
      error: 'network',
    });
  });

  it('probes with an empty export', async () => {
    const { sent, fetch } = fakeFetch();
    const result = await new OtlpHttpExporter({ ...options, fetch }).probe(
      AbortSignal.timeout(1_000),
    );
    expect(result.ok).toBe(true);
    expect(sent).toEqual([
      expect.objectContaining({ url: options.tracesUrl, body: { resourceSpans: [] } }),
    ]);
  });
});
