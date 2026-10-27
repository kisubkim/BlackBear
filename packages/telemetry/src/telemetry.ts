// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { randomBytes } from 'node:crypto';
import { attributeKey, sanitizeAttributes } from './attributes.js';
import type { Attributes } from './attributes.js';
import type { LogRecord } from './logger.js';

/**
 * Traces and metrics (ADR 0011). Metrics are always aggregated in memory, so
 * the session's own numbers can be shown locally (/status). Spans are kept
 * and anything is sent only when an exporter is configured, which the CLI
 * does only for a collector named in the admin policy.
 */

const MS_BOUNDS = [50, 100, 250, 500, 1_000, 2_500, 5_000, 10_000, 30_000, 60_000, 120_000];
const RATE_BOUNDS = [1, 5, 10, 20, 40, 80, 160, 320];

export const METRICS = {
  'bb.turns': { kind: 'counter', unit: '{turn}', description: '끝난 턴 수' },
  'bb.turn.duration': { kind: 'histogram', unit: 'ms', description: '턴 전체 시간' },
  'bb.llm.ttft': { kind: 'histogram', unit: 'ms', description: '요청부터 첫 토큰까지' },
  'bb.llm.duration': { kind: 'histogram', unit: 'ms', description: '모델 응답 한 번의 시간' },
  'bb.llm.tokens': { kind: 'counter', unit: '{token}', description: '입력·출력 토큰 수' },
  'bb.llm.output_rate': {
    kind: 'histogram',
    unit: '{token}/s',
    description: '턴의 출력 토큰 / 모델 응답 시간',
  },
  'bb.tool.duration': { kind: 'histogram', unit: 'ms', description: '도구 실행 시간' },
  'bb.policy.denials': { kind: 'counter', unit: '{call}', description: '거부된 도구 호출' },
} as const;

export type MetricName = keyof typeof METRICS;
export const SPAN_NAMES = ['bb.turn', 'bb.tool'] as const;
export type SpanName = (typeof SPAN_NAMES)[number];
export type SpanStatus = 'unset' | 'ok' | 'error';

export interface SpanData {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  name: SpanName;
  startMs: number;
  endMs: number;
  status: SpanStatus;
  attributes: Attributes;
}

export interface CounterPoint {
  attributes: Attributes;
  value: number;
}

export interface HistogramPoint {
  attributes: Attributes;
  count: number;
  sum: number;
  min: number;
  max: number;
  bounds: readonly number[];
  /** One more than `bounds`: the last bucket counts values above the last bound. */
  bucketCounts: number[];
}

export interface MetricData {
  name: MetricName;
  kind: 'counter' | 'histogram';
  unit: string;
  description: string;
  points: (CounterPoint | HistogramPoint)[];
}

export interface TelemetryBatch {
  /** Start of the aggregation (cumulative metrics). */
  startMs: number;
  timeMs: number;
  spans: SpanData[];
  metrics: MetricData[];
  /** Audit records to forward (ADR 0012); empty unless the admin turned it on. */
  logs: LogRecord[];
}

export interface ExportResult {
  ok: boolean;
  /** HTTP status of the failing request, if any. */
  status?: number;
  /** Short reason code, never response text. */
  error?: string;
}

export interface TelemetryExporter {
  export(batch: TelemetryBatch, signal: AbortSignal): Promise<ExportResult>;
}

export interface TelemetryOptions {
  exporter?: TelemetryExporter | null;
  /** How often to export; 0 = only on flush/shutdown. */
  intervalMs?: number;
  now?: () => number;
  /** Called after every export attempt (for a log line with the outcome only). */
  onExport?: (result: ExportResult, sent: { spans: number; metrics: number; logs: number }) => void;
}

/** Finished spans waiting for export are capped; more are counted and dropped. */
const MAX_PENDING_SPANS = 2_000;

/** A running span. `end` is idempotent. */
export class SpanHandle {
  private ended = false;
  private readonly attributes: Attributes;

  constructor(
    private readonly owner: Telemetry,
    readonly name: SpanName,
    readonly traceId: string,
    readonly spanId: string,
    readonly parentSpanId: string | undefined,
    readonly startMs: number,
    attributes: Attributes,
  ) {
    this.attributes = { ...attributes };
  }

  /** Adds attributes (allow-listed like all others). */
  set(attributes: Readonly<Record<string, unknown>>): void {
    Object.assign(this.attributes, this.owner.clean(attributes));
  }

  end(status: SpanStatus = 'unset', attributes: Readonly<Record<string, unknown>> = {}): void {
    if (this.ended) return;
    this.ended = true;
    this.set(attributes);
    this.owner.finish({
      traceId: this.traceId,
      spanId: this.spanId,
      ...(this.parentSpanId ? { parentSpanId: this.parentSpanId } : {}),
      name: this.name,
      startMs: this.startMs,
      endMs: this.owner.now(),
      status,
      attributes: { ...this.attributes },
    });
  }
}

export interface TelemetrySummary {
  turns: number;
  turnAvgMs: number | null;
  ttftAvgMs: number | null;
  outputRateAvg: number | null;
  promptTokens: number;
  completionTokens: number;
  toolCalls: number;
  toolAvgMs: number | null;
  denials: number;
}

export class Telemetry {
  readonly now: () => number;
  private readonly startMs: number;
  private readonly exporter: TelemetryExporter | null;
  private readonly onExport: TelemetryOptions['onExport'];
  private readonly counters = new Map<MetricName, Map<string, CounterPoint>>();
  private readonly histograms = new Map<MetricName, Map<string, HistogramPoint>>();
  private pending: SpanData[] = [];
  private pendingLogs: LogRecord[] = [];
  private timer: ReturnType<typeof setInterval> | undefined;
  private exporting: Promise<void> | null = null;
  /** Attributes refused by the allowlist, and spans dropped over the cap. */
  droppedAttributes = 0;
  droppedSpans = 0;
  droppedLogs = 0;

  constructor(options: TelemetryOptions = {}) {
    this.now = options.now ?? (() => Date.now());
    this.startMs = this.now();
    this.exporter = options.exporter ?? null;
    this.onExport = options.onExport;
    const interval = options.intervalMs ?? 0;
    if (this.exporter && interval > 0) {
      this.timer = setInterval(() => void this.flush(), interval);
      this.timer.unref?.();
    }
  }

  /** Telemetry that keeps local numbers and sends nothing. */
  static local(): Telemetry {
    return new Telemetry();
  }

  /** Whether anything is sent anywhere. */
  get exports(): boolean {
    return this.exporter !== null;
  }

  clean(attributes: Readonly<Record<string, unknown>>): Attributes {
    const { attributes: kept, dropped } = sanitizeAttributes(attributes);
    this.droppedAttributes += dropped;
    return kept;
  }

  startSpan(
    name: SpanName,
    attributes: Readonly<Record<string, unknown>> = {},
    parent?: SpanHandle,
  ): SpanHandle {
    return new SpanHandle(
      this,
      name,
      parent?.traceId ?? randomBytes(16).toString('hex'),
      randomBytes(8).toString('hex'),
      parent?.spanId,
      this.now(),
      this.clean(attributes),
    );
  }

  /** Called by SpanHandle.end. Spans are only kept when they can be exported. */
  finish(span: SpanData): void {
    if (!this.exporter) return;
    if (this.pending.length >= MAX_PENDING_SPANS) {
      this.droppedSpans++;
      return;
    }
    this.pending.push(span);
  }

  /** Queues an audit record for the collector (only with an exporter). */
  audit(record: LogRecord): void {
    if (!this.exporter) return;
    if (this.pendingLogs.length >= MAX_PENDING_SPANS) {
      this.droppedLogs++;
      return;
    }
    this.pendingLogs.push(record);
  }

  count(name: MetricName, value = 1, attributes: Readonly<Record<string, unknown>> = {}): void {
    if (METRICS[name].kind !== 'counter' || !Number.isFinite(value) || value < 0) return;
    const clean = this.clean(attributes);
    const key = attributeKey(clean);
    let points = this.counters.get(name);
    if (!points) this.counters.set(name, (points = new Map()));
    const point = points.get(key) ?? { attributes: clean, value: 0 };
    point.value += value;
    points.set(key, point);
  }

  record(
    name: MetricName,
    value: number,
    attributes: Readonly<Record<string, unknown>> = {},
  ): void {
    if (METRICS[name].kind !== 'histogram' || !Number.isFinite(value) || value < 0) return;
    const clean = this.clean(attributes);
    const key = attributeKey(clean);
    let points = this.histograms.get(name);
    if (!points) this.histograms.set(name, (points = new Map()));
    const bounds = METRICS[name].unit === 'ms' ? MS_BOUNDS : RATE_BOUNDS;
    const point = points.get(key) ?? {
      attributes: clean,
      count: 0,
      sum: 0,
      min: value,
      max: value,
      bounds,
      bucketCounts: new Array<number>(bounds.length + 1).fill(0),
    };
    point.count++;
    point.sum += value;
    point.min = Math.min(point.min, value);
    point.max = Math.max(point.max, value);
    const bucket = bounds.findIndex((b) => value <= b);
    const index = bucket < 0 ? bounds.length : bucket;
    point.bucketCounts[index] = (point.bucketCounts[index] ?? 0) + 1;
    points.set(key, point);
  }

  /** Cumulative metrics since start (copies). */
  metrics(): MetricData[] {
    const out: MetricData[] = [];
    for (const name of Object.keys(METRICS) as MetricName[]) {
      const spec = METRICS[name];
      const source = spec.kind === 'counter' ? this.counters.get(name) : this.histograms.get(name);
      if (!source || source.size === 0) continue;
      out.push({
        name,
        kind: spec.kind,
        unit: spec.unit,
        description: spec.description,
        points: [...source.values()].map((p) =>
          'bucketCounts' in p ? { ...p, bucketCounts: [...p.bucketCounts] } : { ...p },
        ),
      });
    }
    return out;
  }

  /** This session's numbers, summed over all attribute sets. */
  summary(): TelemetrySummary {
    const sumCounter = (name: MetricName, filter?: (a: Attributes) => boolean): number =>
      [...(this.counters.get(name)?.values() ?? [])]
        .filter((p) => !filter || filter(p.attributes))
        .reduce((n, p) => n + p.value, 0);
    const hist = (name: MetricName): { count: number; sum: number } =>
      [...(this.histograms.get(name)?.values() ?? [])].reduce(
        (acc, p) => ({ count: acc.count + p.count, sum: acc.sum + p.sum }),
        { count: 0, sum: 0 },
      );
    const avg = (h: { count: number; sum: number }): number | null =>
      h.count > 0 ? h.sum / h.count : null;
    const tools = hist('bb.tool.duration');
    return {
      turns: sumCounter('bb.turns'),
      turnAvgMs: avg(hist('bb.turn.duration')),
      ttftAvgMs: avg(hist('bb.llm.ttft')),
      outputRateAvg: avg(hist('bb.llm.output_rate')),
      promptTokens: sumCounter('bb.llm.tokens', (a) => a['bb.token.type'] === 'prompt'),
      completionTokens: sumCounter('bb.llm.tokens', (a) => a['bb.token.type'] === 'completion'),
      toolCalls: tools.count,
      toolAvgMs: avg(tools),
      denials: sumCounter('bb.policy.denials'),
    };
  }

  /** Sends finished spans and the metrics so far. Never throws; one export at a time. */
  async flush(timeoutMs = 10_000): Promise<void> {
    if (!this.exporter) return;
    if (this.exporting) {
      await this.exporting;
      return;
    }
    const spans = this.pending;
    const metrics = this.metrics();
    const logs = this.pendingLogs;
    if (spans.length === 0 && metrics.length === 0 && logs.length === 0) return;
    this.pending = [];
    this.pendingLogs = [];
    const exporter = this.exporter;
    this.exporting = (async () => {
      let result: ExportResult;
      try {
        result = await exporter.export(
          { startMs: this.startMs, timeMs: this.now(), spans, metrics, logs },
          AbortSignal.timeout(timeoutMs),
        );
      } catch {
        result = { ok: false, error: 'exception' };
      }
      this.onExport?.(result, { spans: spans.length, metrics: metrics.length, logs: logs.length });
    })();
    try {
      await this.exporting;
    } finally {
      this.exporting = null;
    }
  }

  /** Stops the timer and sends what is left, waiting at most `timeoutMs`. */
  async shutdown(timeoutMs = 3_000): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    await this.flush(timeoutMs);
  }
}
