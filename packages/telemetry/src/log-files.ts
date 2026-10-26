// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { appendFileSync, mkdirSync, readdirSync, statSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import type { LogRecord, LogSink } from './logger.js';

/**
 * Local log files (ADR 0011): `blackbear-YYYY-MM-DD.log`, then
 * `blackbear-YYYY-MM-DD.1.log`, `.2.log` … once a file reaches the size
 * limit. Only files with exactly this name shape are ever deleted.
 */
const LOG_FILE = /^blackbear-(\d{4})-(\d{2})-(\d{2})(?:\.(\d{1,4}))?\.log$/;
const MAX_PARTS = 9_999;

function localDay(d: Date): string {
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()]
    .map((n) => String(n).padStart(2, '0'))
    .join('-');
}

export function logFileName(day: string, part: number): string {
  return `blackbear-${day}${part > 0 ? `.${part}` : ''}.log`;
}

function sizeOf(path: string): number {
  try {
    return statSync(path).size;
  } catch {
    return 0;
  }
}

export interface RotatingFileSinkOptions {
  dir: string;
  maxBytes: number;
  now?: () => Date;
}

/** Appends JSON lines, one file per day, a new part when a file is full. Never throws. */
export class RotatingFileSink implements LogSink {
  private readonly now: () => Date;
  private day = '';
  private part = 0;
  private size = 0;
  private failed = false;

  constructor(private readonly options: RotatingFileSinkOptions) {
    this.now = options.now ?? (() => new Date());
  }

  /** The file the next record goes to. */
  get path(): string {
    this.select(0);
    return join(this.options.dir, logFileName(this.day, this.part));
  }

  write(record: LogRecord): void {
    if (this.failed) return;
    const line = `${JSON.stringify(record)}\n`;
    const bytes = Buffer.byteLength(line);
    try {
      this.select(bytes);
      mkdirSync(this.options.dir, { recursive: true });
      appendFileSync(join(this.options.dir, logFileName(this.day, this.part)), line, {
        encoding: 'utf8',
        mode: 0o600,
      });
      this.size += bytes;
    } catch {
      // Logging must not take the CLI down; stop trying after the first failure.
      this.failed = true;
    }
  }

  /** Picks the day's file that still has room for `bytes` more. */
  private select(bytes: number): void {
    const day = localDay(this.now());
    if (day !== this.day) {
      this.day = day;
      this.part = 0;
      this.size = sizeOf(join(this.options.dir, logFileName(day, 0)));
    }
    while (this.size > 0 && this.size + bytes > this.options.maxBytes && this.part < MAX_PARTS) {
      this.part++;
      this.size = sizeOf(join(this.options.dir, logFileName(this.day, this.part)));
    }
  }
}

/**
 * Deletes log files whose day is more than `retentionDays` days before today.
 * Returns how many were deleted and how many could not be.
 */
export function pruneLogFiles(
  dir: string,
  retentionDays: number,
  now: Date = new Date(),
): { deleted: number; failed: number } {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return { deleted: 0, failed: 0 };
  }
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const oldest = new Date(today);
  oldest.setDate(oldest.getDate() - retentionDays);
  let deleted = 0;
  let failed = 0;
  for (const name of names) {
    const match = LOG_FILE.exec(name);
    if (!match) continue;
    const day = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
    if (day >= oldest) continue;
    try {
      unlinkSync(join(dir, name));
      deleted++;
    } catch {
      failed++;
    }
  }
  return { deleted, failed };
}
