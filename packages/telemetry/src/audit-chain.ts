// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { AUDIT_CHAIN_START, auditHash } from './logger.js';
import type { LogRecord } from './logger.js';

/**
 * Checking the audit hash chain in the local log files (ADR 0012). The chain
 * shows a removed, inserted or edited audit record; it cannot stop someone who
 * rewrites every record after the change (there is no secret key), which is
 * what sending the records to the collector is for. Files deleted by the
 * retention leave the first remaining record pointing at a missing one; that
 * start is reported, not counted as a break.
 */

const LOG_FILE = /^blackbear-(\d{4}-\d{2}-\d{2})(?:\.(\d{1,4}))?\.log$/;

/** Log files in write order (day, then part). */
export function logFilesInOrder(dir: string): string[] {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  return names
    .map((n) => ({ n, m: LOG_FILE.exec(n) }))
    .filter((x): x is { n: string; m: RegExpExecArray } => x.m !== null)
    .sort((a, b) =>
      a.m[1] === b.m[1]
        ? Number(a.m[2] ?? 0) - Number(b.m[2] ?? 0)
        : (a.m[1] ?? '') < (b.m[1] ?? '')
          ? -1
          : 1,
    )
    .map((x) => join(dir, x.n));
}

function auditRecords(file: string): { line: number; record: LogRecord }[] {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    return [];
  }
  const out: { line: number; record: LogRecord }[] = [];
  text.split('\n').forEach((raw, i) => {
    if (raw.trim() === '') return;
    try {
      const record = JSON.parse(raw) as LogRecord;
      if (record.category === 'security' && typeof record.hash === 'string')
        out.push({ line: i + 1, record });
    } catch {
      // A broken line is not an audit record; verify reports it through the chain.
    }
  });
  return out;
}

/** Hash of the newest audit record, to continue the chain after a restart. */
export function lastAuditHash(dir: string): string {
  const files = logFilesInOrder(dir);
  for (let i = files.length - 1; i >= 0; i--) {
    const records = auditRecords(files[i] ?? '');
    const last = records.at(-1);
    if (last?.record.hash) return last.record.hash;
  }
  return AUDIT_CHAIN_START;
}

export interface ChainBreak {
  file: string;
  line: number;
  problem: 'edited' | 'missing_before';
}

export interface ChainReport {
  files: number;
  records: number;
  /** The first record continues a chain whose start is gone (older files deleted). */
  startsMidChain: boolean;
  breaks: ChainBreak[];
}

export function verifyAuditChain(dir: string): ChainReport {
  const files = logFilesInOrder(dir);
  const report: ChainReport = {
    files: files.length,
    records: 0,
    startsMidChain: false,
    breaks: [],
  };
  // Several Blackbear processes may write at once, each continuing from the last
  // record it saw, so the chain can fork. A record is in order when its prev is
  // the start or any earlier record; a prev nobody wrote means a record is gone.
  const seen = new Set<string>([AUDIT_CHAIN_START]);
  let first = true;
  for (const file of files) {
    for (const { line, record } of auditRecords(file)) {
      report.records++;
      const { hash, ...rest } = record;
      if (auditHash(rest) !== hash) report.breaks.push({ file, line, problem: 'edited' });
      if (first) report.startsMidChain = record.prev !== AUDIT_CHAIN_START;
      else if (!seen.has(record.prev ?? ''))
        report.breaks.push({ file, line, problem: 'missing_before' });
      if (first && record.prev) seen.add(record.prev);
      first = false;
      if (hash) seen.add(hash);
    }
  }
  return report;
}
