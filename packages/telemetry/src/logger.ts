// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { redact } from '@blackbear/shared';

export const LOG_LEVELS = ['debug', 'info', 'warn', 'error', 'silent'] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];
export type WritableLevel = Exclude<LogLevel, 'silent'>;

const SEVERITY: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
  silent: 100,
};

export function isLogLevel(value: string): value is LogLevel {
  return (LOG_LEVELS as readonly string[]).includes(value);
}

export type LogCategory = 'diagnostic' | 'security';

export interface LogFields {
  opId?: string | undefined;
  code?: string | undefined;
  data?: Record<string, unknown> | undefined;
}

export interface LogRecord {
  ts: string;
  level: WritableLevel;
  category: LogCategory;
  event: string;
  opId?: string;
  code?: string;
  data?: unknown;
  /** Audit records only: hash of the previous audit record, and of this one (ADR 0012). */
  prev?: string;
  hash?: string;
}

export interface LogSink {
  write(record: LogRecord): void;
}

/** Appends JSON lines to a local file. Write failures never crash the app. */
export class FileSink implements LogSink {
  private failed = false;

  constructor(readonly path: string) {}

  write(record: LogRecord): void {
    if (this.failed) return;
    try {
      mkdirSync(dirname(this.path), { recursive: true });
      appendFileSync(this.path, `${JSON.stringify(record)}\n`, { encoding: 'utf8', mode: 0o600 });
    } catch {
      // Logging must not take the CLI down; stop trying after the first failure.
      this.failed = true;
    }
  }
}

export class MemorySink implements LogSink {
  readonly records: LogRecord[] = [];
  write(record: LogRecord): void {
    this.records.push(record);
  }
}

export const nullSink: LogSink = { write: () => undefined };

export interface LoggerOptions {
  level: LogLevel;
  sink: LogSink;
  now?: () => Date;
  /** Hash of the last audit record written before (continues the chain across runs). */
  lastAuditHash?: string;
}

/** Start of an audit chain with no earlier record. */
export const AUDIT_CHAIN_START = '0'.repeat(64);

/**
 * Hash of an audit record: SHA-256 over its JSON without `hash` (keys in the
 * order written). `prev` is part of it, which links the records into a chain.
 */
export function auditHash(record: Omit<LogRecord, 'hash'>): string {
  return createHash('sha256').update(JSON.stringify(record)).digest('hex');
}

/**
 * Structured local logger. Every record passes through `redact`, so callers
 * cannot accidentally persist prompts, source code or secrets. Security audit
 * records are written regardless of the diagnostic level (unless `silent`).
 */
export class Logger {
  private readonly level: LogLevel;
  private readonly sink: LogSink;
  private readonly now: () => Date;
  private lastAudit: string;
  /** Also receives every audit record (e.g. for the collector); set after start. */
  private forward: ((record: LogRecord) => void) | null = null;

  constructor(options: LoggerOptions) {
    this.level = options.level;
    this.sink = options.sink;
    this.now = options.now ?? (() => new Date());
    this.lastAudit = options.lastAuditHash ?? AUDIT_CHAIN_START;
  }

  /** Sends audit records to `fn` too (after they are written locally). */
  forwardAudit(fn: ((record: LogRecord) => void) | null): void {
    this.forward = fn;
  }

  static silent(): Logger {
    return new Logger({ level: 'silent', sink: nullSink });
  }

  debug(event: string, fields?: LogFields): void {
    this.log('debug', event, fields);
  }
  info(event: string, fields?: LogFields): void {
    this.log('info', event, fields);
  }
  warn(event: string, fields?: LogFields): void {
    this.log('warn', event, fields);
  }
  error(event: string, fields?: LogFields): void {
    this.log('error', event, fields);
  }

  log(level: WritableLevel, event: string, fields: LogFields = {}): void {
    if (SEVERITY[level] < SEVERITY[this.level]) return;
    this.emit(level, 'diagnostic', event, fields);
  }

  /** Low-level entry point for typed security audit events (see @blackbear/policy). */
  security(level: WritableLevel, event: string, fields: LogFields = {}): void {
    if (this.level === 'silent') return;
    this.emit(level, 'security', event, fields);
  }

  private emit(
    level: WritableLevel,
    category: LogCategory,
    event: string,
    fields: LogFields,
  ): void {
    const record: LogRecord = { ts: this.now().toISOString(), level, category, event };
    if (fields.opId) record.opId = fields.opId;
    if (fields.code) record.code = fields.code;
    if (fields.data) record.data = redact(fields.data);
    if (category === 'security') {
      // Audit records form a hash chain, so removing or editing one shows (ADR 0012).
      record.prev = this.lastAudit;
      record.hash = auditHash(record);
      this.lastAudit = record.hash;
    }
    this.sink.write(record);
    if (category === 'security') this.forward?.(record);
  }
}
