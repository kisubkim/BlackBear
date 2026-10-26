// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Logger, RotatingFileSink, logFileName, pruneLogFiles } from '@blackbear/telemetry';

const dirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'bb-logs-'));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('log files (ADR 0011)', () => {
  it('writes one file per day and goes on in a new part when a file is full', () => {
    const dir = tempDir();
    let now = new Date(2026, 9, 26, 10);
    const sink = new RotatingFileSink({ dir, maxBytes: 300, now: () => now });
    const logger = new Logger({ level: 'info', sink, now: () => now });
    expect(sink.path).toBe(join(dir, 'blackbear-2026-10-26.log'));
    for (let i = 0; i < 6; i++) logger.info('test.event', { data: { i } });
    const day = readdirSync(dir).sort();
    expect(day.length).toBeGreaterThan(1);
    expect(day).toContain('blackbear-2026-10-26.log');
    expect(day).toContain('blackbear-2026-10-26.1.log');
    for (const name of day) {
      expect(name).toMatch(/^blackbear-2026-10-26(\.\d+)?\.log$/);
      expect(readFileSync(join(dir, name)).length).toBeLessThanOrEqual(300);
    }
    const lines = day.flatMap((n) => readFileSync(join(dir, n), 'utf8').trim().split('\n'));
    expect(lines).toHaveLength(6);
    expect(sink.path).toBe(join(dir, `blackbear-2026-10-26.${day.length - 1}.log`));
    // The next day starts again at part 0.
    now = new Date(2026, 9, 27, 0, 1);
    logger.info('test.event');
    expect(readdirSync(dir)).toContain('blackbear-2026-10-27.log');
  });

  it('continues an existing full file in the next part after a restart', () => {
    const dir = tempDir();
    const now = (): Date => new Date(2026, 9, 26, 10);
    writeFileSync(join(dir, logFileName('2026-10-26', 0)), 'x'.repeat(500));
    const sink = new RotatingFileSink({ dir, maxBytes: 300, now });
    new Logger({ level: 'info', sink, now }).info('after.restart');
    expect(readFileSync(join(dir, 'blackbear-2026-10-26.1.log'), 'utf8')).toContain(
      'after.restart',
    );
  });

  it('deletes only Blackbear log files older than the retention', () => {
    const dir = tempDir();
    for (const name of [
      'blackbear-2026-09-25.log',
      'blackbear-2026-09-25.3.log',
      'blackbear-2026-09-26.log', // exactly 30 days: kept
      'blackbear-2026-10-26.log',
      'other-2020-01-01.log',
      'blackbear-2020-01-01.txt',
      'notes.log',
    ]) {
      writeFileSync(join(dir, name), '');
    }
    const result = pruneLogFiles(dir, 30, new Date(2026, 9, 26, 12));
    expect(result).toEqual({ deleted: 2, failed: 0 });
    expect(readdirSync(dir).sort()).toEqual([
      'blackbear-2020-01-01.txt',
      'blackbear-2026-09-26.log',
      'blackbear-2026-10-26.log',
      'notes.log',
      'other-2020-01-01.log',
    ]);
    expect(pruneLogFiles(join(dir, 'missing'), 30)).toEqual({ deleted: 0, failed: 0 });
  });
});
