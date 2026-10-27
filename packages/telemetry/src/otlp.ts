// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import type { AttributeValue, Attributes } from './attributes.js';
import type {
  CounterPoint,
  ExportResult,
  HistogramPoint,
  MetricData,
  SpanData,
  TelemetryBatch,
  TelemetryExporter,
} from './telemetry.js';
import type { LogRecord } from './logger.js';

/**
 * OTLP/HTTP with JSON bodies (`/v1/traces`, `/v1/metrics`), written in-house
 * instead of the OpenTelemetry SDK (ADR 0011): no extra packages to vet and
 * ship, and the request bodies are built only from allow-listed data. Ids are
 * hex strings and 64-bit integers decimal strings, as the OTLP JSON encoding
 * requires. Failed exports are dropped, not retried.
 */

export interface OtlpExporterOptions {
  tracesUrl: string;
  metricsUrl: string;
  /** OTLP logs, for audit records (ADR 0012). */
  logsUrl?: string;
  /** Extra headers (e.g. an access token read from an environment variable). */
  headers?: Readonly<Record<string, string>>;
  serviceVersion: string;
  fetch?: typeof fetch;
}

type OtlpValue =
  { stringValue: string } | { intValue: string } | { doubleValue: number } | { boolValue: boolean };

const SPAN_KIND_INTERNAL = 1;
const STATUS_CODE = { unset: 0, ok: 1, error: 2 } as const;
const TEMPORALITY_CUMULATIVE = 2;

function value(v: AttributeValue): OtlpValue {
  if (typeof v === 'string') return { stringValue: v };
  if (typeof v === 'boolean') return { boolValue: v };
  return Number.isInteger(v) ? { intValue: String(v) } : { doubleValue: v };
}

function attributes(attrs: Attributes): { key: string; value: OtlpValue }[] {
  return Object.entries(attrs)
    .filter((e): e is [string, AttributeValue] => e[1] !== undefined)
    .map(([key, v]) => ({ key, value: value(v) }));
}

const nanos = (ms: number): string => (BigInt(Math.round(ms)) * 1_000_000n).toString();

function resource(version: string) {
  return {
    // No host, user or folder names: only what identifies the program.
    attributes: [
      { key: 'service.name', value: { stringValue: 'blackbear' } },
      { key: 'service.version', value: { stringValue: version } },
    ],
  };
}

export function otlpTraces(spans: readonly SpanData[], version: string): unknown {
  return {
    resourceSpans: [
      {
        resource: resource(version),
        scopeSpans: [
          {
            scope: { name: 'blackbear', version },
            spans: spans.map((s) => ({
              traceId: s.traceId,
              spanId: s.spanId,
              ...(s.parentSpanId ? { parentSpanId: s.parentSpanId } : {}),
              name: s.name,
              kind: SPAN_KIND_INTERNAL,
              startTimeUnixNano: nanos(s.startMs),
              endTimeUnixNano: nanos(s.endMs),
              attributes: attributes(s.attributes),
              status: { code: STATUS_CODE[s.status] },
            })),
          },
        ],
      },
    ],
  };
}

function metric(m: MetricData, startMs: number, timeMs: number): unknown {
  const times = { startTimeUnixNano: nanos(startMs), timeUnixNano: nanos(timeMs) };
  const head = { name: m.name, unit: m.unit, description: m.description };
  if (m.kind === 'counter') {
    return {
      ...head,
      sum: {
        aggregationTemporality: TEMPORALITY_CUMULATIVE,
        isMonotonic: true,
        dataPoints: (m.points as CounterPoint[]).map((p) => ({
          attributes: attributes(p.attributes),
          ...times,
          asInt: String(Math.round(p.value)),
        })),
      },
    };
  }
  return {
    ...head,
    histogram: {
      aggregationTemporality: TEMPORALITY_CUMULATIVE,
      dataPoints: (m.points as HistogramPoint[]).map((p) => ({
        attributes: attributes(p.attributes),
        ...times,
        count: String(p.count),
        sum: p.sum,
        min: p.min,
        max: p.max,
        bucketCounts: p.bucketCounts.map(String),
        explicitBounds: [...p.bounds],
      })),
    },
  };
}

export function otlpMetrics(
  metrics: readonly MetricData[],
  startMs: number,
  timeMs: number,
  version: string,
): unknown {
  return {
    resourceMetrics: [
      {
        resource: resource(version),
        scopeMetrics: [
          {
            scope: { name: 'blackbear', version },
            metrics: metrics.map((m) => metric(m, startMs, timeMs)),
          },
        ],
      },
    ],
  };
}

const SEVERITY: Record<string, { n: number; text: string }> = {
  debug: { n: 5, text: 'DEBUG' },
  info: { n: 9, text: 'INFO' },
  warn: { n: 13, text: 'WARN' },
  error: { n: 17, text: 'ERROR' },
};

/** Audit records as OTLP logs: the event as body, scalar data fields and the chain as attributes. */
export function otlpLogs(records: readonly LogRecord[], version: string): unknown {
  return {
    resourceLogs: [
      {
        resource: resource(version),
        scopeLogs: [
          {
            scope: { name: 'blackbear.audit', version },
            logRecords: records.map((r) => {
              const attrs: { key: string; value: OtlpValue }[] = [];
              const add = (key: string, v: unknown): void => {
                if (
                  typeof v === 'string' ||
                  typeof v === 'boolean' ||
                  (typeof v === 'number' && Number.isFinite(v))
                )
                  attrs.push({ key, value: value(v) });
              };
              for (const [k, v] of Object.entries((r.data ?? {}) as Record<string, unknown>))
                add(`bb.audit.${k}`, v);
              add('bb.op_id', r.opId);
              add('bb.audit.prev', r.prev);
              add('bb.audit.hash', r.hash);
              const sev = SEVERITY[r.level] ?? { n: 9, text: 'INFO' };
              return {
                timeUnixNano: nanos(Date.parse(r.ts)),
                severityNumber: sev.n,
                severityText: sev.text,
                body: { stringValue: r.event },
                attributes: attrs,
              };
            }),
          },
        ],
      },
    ],
  };
}

export class OtlpHttpExporter implements TelemetryExporter {
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly options: OtlpExporterOptions) {
    this.fetchImpl = options.fetch ?? fetch;
  }

  async export(batch: TelemetryBatch, signal: AbortSignal): Promise<ExportResult> {
    const version = this.options.serviceVersion;
    const requests: [string, unknown][] = [];
    if (batch.spans.length > 0)
      requests.push([this.options.tracesUrl, otlpTraces(batch.spans, version)]);
    if (batch.metrics.length > 0) {
      requests.push([
        this.options.metricsUrl,
        otlpMetrics(batch.metrics, batch.startMs, batch.timeMs, version),
      ]);
    }
    if (batch.logs.length > 0 && this.options.logsUrl) {
      requests.push([this.options.logsUrl, otlpLogs(batch.logs, version)]);
    }
    for (const [url, body] of requests) {
      const result = await this.post(url, body, signal);
      if (!result.ok) return result;
    }
    return { ok: true };
  }

  /** Sends an empty export (for `doctor`): checks reachability without any data. */
  async probe(signal: AbortSignal): Promise<ExportResult> {
    return this.post(this.options.tracesUrl, { resourceSpans: [] }, signal);
  }

  private async post(url: string, body: unknown, signal: AbortSignal): Promise<ExportResult> {
    try {
      const response = await this.fetchImpl(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...this.options.headers },
        body: JSON.stringify(body),
        signal,
        redirect: 'error',
      });
      // The response body is not read into anything that is logged or shown.
      await response.body?.cancel().catch(() => undefined);
      return response.ok ? { ok: true } : { ok: false, status: response.status, error: 'http' };
    } catch (err) {
      const name = err instanceof Error ? err.name : '';
      return {
        ok: false,
        error: name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : 'network',
      };
    }
  }
}
