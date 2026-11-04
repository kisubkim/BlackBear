// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

/**
 * Applies the hunks of a change preview ("@@ -a,b +c,d @@", " ", "-", "+"
 * rows) to a text, forward (before → after) or in reverse (after → before),
 * so the editor can show a real side-by-side diff. Returns null when the
 * preview is cut short or does not match the text (the file changed since):
 * the caller then shows the preview itself.
 */

interface Hunk {
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
  rows: string[];
}

const HEADER = /^@@ -(\d+),(\d+) \+(\d+),(\d+) @@$/;

function parseHunks(lines: readonly string[]): Hunk[] | null {
  const hunks: Hunk[] = [];
  for (const line of lines) {
    const header = HEADER.exec(line);
    if (header) {
      hunks.push({
        oldStart: Number(header[1]),
        oldCount: Number(header[2]),
        newStart: Number(header[3]),
        newCount: Number(header[4]),
        rows: [],
      });
      continue;
    }
    const kind = line[0];
    const hunk = hunks.at(-1);
    if (!hunk || (kind !== ' ' && kind !== '-' && kind !== '+')) return null;
    hunk.rows.push(line);
  }
  return hunks;
}

function splitLines(text: string): string[] {
  if (text === '') return [];
  const lines = text.split('\n');
  if (lines.at(-1) === '') lines.pop();
  return lines;
}

export function applyHunks(
  text: string,
  preview: readonly string[],
  direction: 'forward' | 'reverse',
): string | null {
  const hunks = parseHunks(preview);
  if (!hunks || hunks.length === 0) return null;
  const forward = direction === 'forward';
  const source = splitLines(text);
  const out: string[] = [];
  let cursor = 0;
  for (const hunk of hunks) {
    const start = forward ? hunk.oldStart : hunk.newStart;
    const count = forward ? hunk.oldCount : hunk.newCount;
    // Headers count from 1; an empty side names the line after which text goes.
    const at = count > 0 ? start - 1 : start;
    if (at < cursor || at > source.length) return null;
    out.push(...source.slice(cursor, at));
    let index = at;
    const consumed = forward ? '-' : '+';
    for (const row of hunk.rows) {
      const kind = row[0];
      const body = row.slice(1);
      if (kind === ' ' || kind === consumed) {
        if (source[index] !== body) return null;
        index++;
        if (kind === ' ') out.push(body);
      } else {
        out.push(body);
      }
    }
    cursor = index;
  }
  out.push(...source.slice(cursor));
  if (out.length === 0) return '';
  // A new file's last line break is unknown from the preview: none is added.
  const endsWithNewline = text.endsWith('\n');
  return `${out.join('\n')}${endsWithNewline ? '\n' : ''}`;
}
