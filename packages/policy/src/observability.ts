// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { hostIsDenied } from './endpoint.js';
import type { PolicyNote } from './policy.js';
import { DEFAULT_LOG_FILE_MB, DEFAULT_LOG_RETENTION_DAYS } from './schema.js';

/**
 * Local logs and telemetry export (ADR 0011).
 *
 * Logs stay on the PC: one file per day, a new file when one grows past the
 * size limit, old files deleted at start. Traces and metrics leave the PC only
 * when the admin names an OTLP collector, the collector passes the model
 * network rules (TLS, denied hosts) and the user has not turned export off.
 * The check is in-app (L1), like model traffic.
 */

export interface LoggingPolicy {
  retentionDays: number;
  maxRetentionDays: number;
  maxFileBytes: number;
}

export interface OtlpPolicy {
  /** Collector base URL without a trailing slash. */
  endpoint: string;
  /** OTLP/HTTP paths under the endpoint. */
  tracesUrl: string;
  metricsUrl: string;
  logsUrl: string;
  /** Send audit records too (ADR 0012). */
  auditLogs: boolean;
  /** Header name → environment variable holding its value. */
  headersEnv: Readonly<Record<string, string>>;
  timeoutMs: number;
  intervalMs: number;
}

export interface TelemetryPolicy {
  /** Null when nothing is sent anywhere (the default). */
  otlp: OtlpPolicy | null;
}

export const TELEMETRY_OFF: TelemetryPolicy = { otlp: null };

export const DEFAULT_LOGGING: LoggingPolicy = {
  retentionDays: DEFAULT_LOG_RETENTION_DAYS,
  maxRetentionDays: DEFAULT_LOG_RETENTION_DAYS,
  maxFileBytes: DEFAULT_LOG_FILE_MB * 1024 * 1024,
};

export function resolveLogging(
  user: { retentionDays: number; maxFileMB: number },
  maxRetentionDays: number,
  notes: PolicyNote[],
): LoggingPolicy {
  if (user.retentionDays > maxRetentionDays) {
    notes.push({
      kind: 'user_limit_capped',
      detail: `logging.retentionDays ${user.retentionDays} → ${maxRetentionDays}`,
    });
  }
  return {
    retentionDays: Math.min(user.retentionDays, maxRetentionDays),
    maxRetentionDays,
    maxFileBytes: user.maxFileMB * 1024 * 1024,
  };
}

export interface TelemetryInput {
  otlp?:
    | {
        endpoint: string;
        headersEnv: Record<string, string>;
        timeoutMs: number;
        intervalMs: number;
        auditLogs?: boolean | undefined;
      }
    | undefined;
}

/** The collector the admin named, if it passes the model network rules and the user keeps export on. */
export function resolveTelemetry(
  input: TelemetryInput,
  network: { requireTls: boolean; deniedHosts: readonly string[] },
  userExport: boolean,
  notes: PolicyNote[],
): TelemetryPolicy {
  const otlp = input.otlp;
  if (!otlp) return TELEMETRY_OFF;
  let url: URL;
  try {
    url = new URL(otlp.endpoint);
  } catch {
    notes.push({
      kind: 'admin_entry_invalid',
      detail: `telemetry.otlp.endpoint: ${otlp.endpoint.slice(0, 80)}`,
    });
    return TELEMETRY_OFF;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    notes.push({ kind: 'admin_entry_invalid', detail: 'telemetry.otlp.endpoint: http(s)만 가능' });
    return TELEMETRY_OFF;
  }
  if (network.requireTls && url.protocol !== 'https:') {
    notes.push({
      kind: 'admin_entry_invalid',
      detail: 'telemetry.otlp.endpoint: network.model.requireTls 때문에 https만 가능',
    });
    return TELEMETRY_OFF;
  }
  if (hostIsDenied(url.hostname.toLowerCase(), network.deniedHosts)) {
    notes.push({ kind: 'admin_entry_denied_host', detail: `telemetry.otlp.endpoint: ${url.host}` });
    return TELEMETRY_OFF;
  }
  if (!userExport) return TELEMETRY_OFF;
  url.search = '';
  url.hash = '';
  const endpoint = url.toString().replace(/\/+$/, '');
  return {
    otlp: {
      endpoint,
      tracesUrl: `${endpoint}/v1/traces`,
      metricsUrl: `${endpoint}/v1/metrics`,
      logsUrl: `${endpoint}/v1/logs`,
      auditLogs: otlp.auditLogs ?? false,
      headersEnv: { ...otlp.headersEnv },
      timeoutMs: otlp.timeoutMs,
      intervalMs: otlp.intervalMs,
    },
  };
}
