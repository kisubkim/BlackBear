// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { describe, expect, it } from 'vitest';
import { Telemetry, sanitizeAttributes } from '@blackbear/telemetry';
import type { ExportResult, TelemetryBatch, TelemetryExporter } from '@blackbear/telemetry';

class MemoryExporter implements TelemetryExporter {
  batches: TelemetryBatch[] = [];
  result: ExportResult = { ok: true };
  export(batch: TelemetryBatch): Promise<ExportResult> {
    this.batches.push(batch);
    return Promise.resolve(this.result);
  }
}

describe('attribute allowlist (ADR 0011)', () => {
  it('keeps known keys with identifier-shaped values and drops the rest', () => {
    const { attributes, dropped } = sanitizeAttributes({
      'bb.model': 'Qwen/Qwen3-32B',
      'bb.tool.name': 'read_file',
      'bb.tool.ok': true,
      'bb.iterations': 3,
      // Unknown key, text with spaces, a path-like value, wrong types.
      'bb.prompt': '비밀 질문',
      'bb.status': 'two words',
      'bb.reason': 'C:\\Users\\me\\secret.txt',
      'bb.mode': 'x'.repeat(65),
      'http.status_code': -1,
      'bb.tokens.prompt': 1.5,
      'bb.error.code': 7,
    });
    expect(attributes).toEqual({
      'bb.model': 'Qwen/Qwen3-32B',
      'bb.tool.name': 'read_file',
      'bb.tool.ok': true,
      'bb.iterations': 3,
    });
    expect(dropped).toBe(7);
  });
});

describe('Telemetry', () => {
  it('aggregates counters and histograms per attribute set and sums them up', () => {
    const t = Telemetry.local();
    t.count('bb.turns', 1, { 'bb.status': 'completed' });
    t.count('bb.turns', 1, { 'bb.status': 'completed' });
    t.count('bb.turns', 1, { 'bb.status': 'cancelled' });
    t.record('bb.llm.ttft', 40);
    t.record('bb.llm.ttft', 160);
    t.record('bb.tool.duration', 200_000, { 'bb.tool.name': 'run_command' });
    t.count('bb.llm.tokens', 120, { 'bb.token.type': 'prompt' });
    t.count('bb.llm.tokens', 30, { 'bb.token.type': 'completion' });
    // Wrong kind or invalid values are ignored.
    t.count('bb.llm.ttft', 1);
    t.record('bb.tool.duration', Number.NaN);
    const turns = t.metrics().find((m) => m.name === 'bb.turns');
    expect(turns?.points).toHaveLength(2);
    const ttft = t.metrics().find((m) => m.name === 'bb.llm.ttft')?.points[0];
    expect(ttft).toMatchObject({ count: 2, sum: 200, min: 40, max: 160 });
    const tool = t.metrics().find((m) => m.name === 'bb.tool.duration')?.points[0];
    // Above the last bound: the overflow bucket.
    expect(tool && 'bucketCounts' in tool ? tool.bucketCounts.at(-1) : 0).toBe(1);
    expect(t.summary()).toMatchObject({
      turns: 3,
      ttftAvgMs: 100,
      toolCalls: 1,
      promptTokens: 120,
      completionTokens: 30,
      denials: 0,
    });
  });

  it('keeps spans and sends anything only with an exporter', async () => {
    const local = Telemetry.local();
    local.startSpan('bb.turn').end('ok');
    expect(local.exports).toBe(false);
    await local.flush();

    let now = 1_000;
    const exporter = new MemoryExporter();
    const sent: { spans: number; metrics: number }[] = [];
    const t = new Telemetry({ exporter, now: () => now, onExport: (_r, s) => sent.push(s) });
    const turn = t.startSpan('bb.turn', { 'bb.model': 'gemma4:12b', text: 'ignored' });
    now = 1_200;
    const tool = t.startSpan('bb.tool', { 'bb.tool.name': 'read_file' }, turn);
    now = 1_500;
    tool.end('ok');
    tool.end('error'); // a second end changes nothing
    turn.end('ok', { 'bb.iterations': 2 });
    t.count('bb.turns', 1);
    await t.flush();
    expect(exporter.batches).toHaveLength(1);
    const [toolSpan, turnSpan] = exporter.batches[0]?.spans ?? [];
    expect(turnSpan).toMatchObject({
      name: 'bb.turn',
      startMs: 1_000,
      endMs: 1_500,
      status: 'ok',
      attributes: { 'bb.model': 'gemma4:12b', 'bb.iterations': 2 },
    });
    expect(toolSpan?.traceId).toBe(turnSpan?.traceId);
    expect(toolSpan?.parentSpanId).toBe(turnSpan?.spanId);
    expect(turnSpan?.traceId).toMatch(/^[0-9a-f]{32}$/);
    expect(toolSpan?.spanId).toMatch(/^[0-9a-f]{16}$/);
    expect(t.droppedAttributes).toBe(1);
    expect(sent).toEqual([{ spans: 2, metrics: 1, logs: 0 }]);
    // Spans go once; cumulative metrics go again on the next flush.
    await t.shutdown();
    expect(exporter.batches[1]?.spans).toEqual([]);
    expect(exporter.batches[1]?.metrics).toHaveLength(1);
  });

  it('reports a failed or throwing export without throwing', async () => {
    const results: ExportResult[] = [];
    const t = new Telemetry({
      exporter: { export: () => Promise.reject(new Error('boom')) },
      onExport: (r) => results.push(r),
    });
    t.count('bb.turns');
    await expect(t.flush()).resolves.toBeUndefined();
    expect(results).toEqual([{ ok: false, error: 'exception' }]);
  });
});
