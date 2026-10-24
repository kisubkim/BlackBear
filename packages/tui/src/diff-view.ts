// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { truncateToWidth } from './width.js';

/**
 * Diff rows for the approval question and the transcript. File content comes
 * from the model, so control characters (escape sequences could move the
 * cursor or hide rows of the very diff being approved) are made visible.
 */

export type DiffTone = 'added' | 'removed' | 'hunk' | 'context';

export interface DiffRow {
  text: string;
  tone: DiffTone;
}

const TAB = '    ';

/** Replaces tabs with spaces and every other control character with "�". */
export function sanitizeForScreen(text: string): string {
  let out = '';
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if (ch === '\t') out += TAB;
    else if (code < 0x20 || code === 0x7f || (code >= 0x80 && code <= 0x9f)) out += '�';
    else out += ch;
  }
  return out;
}

function toneOf(line: string): DiffTone {
  if (line.startsWith('@@')) return 'hunk';
  if (line.startsWith('+')) return 'added';
  if (line.startsWith('-')) return 'removed';
  return 'context';
}

/** One row per diff line, cut to `width` columns (code is not wrapped). */
export function diffRows(lines: readonly string[], width: number): DiffRow[] {
  const max = Math.max(1, width);
  return lines.map((line) => ({
    text: truncateToWidth(sanitizeForScreen(line), max),
    tone: toneOf(line),
  }));
}
