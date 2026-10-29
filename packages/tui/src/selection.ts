// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { stripAnsi } from './markdown.js';
import type { DisplayRow, Line } from './transcript.js';
import { textWidth } from './width.js';

/**
 * Selecting conversation text with the mouse (drag) to copy it. Positions are
 * transcript rows (absolute, so a selection stays put while scrolling) and
 * display columns of the row as drawn (gutter included).
 *
 * What is copied: a line selected as a whole gives its original text (an
 * answer's Markdown source, not the wrapped screen rows); a partly selected
 * line gives the selected part of the rows as shown, without the gutter.
 */
export interface SelectionPoint {
  row: number;
  col: number;
}

export interface Selection {
  anchor: SelectionPoint;
  focus: SelectionPoint;
}

const before = (a: SelectionPoint, b: SelectionPoint): boolean =>
  a.row < b.row || (a.row === b.row && a.col <= b.col);

export function orderSelection(sel: Selection): { start: SelectionPoint; end: SelectionPoint } {
  return before(sel.anchor, sel.focus)
    ? { start: sel.anchor, end: sel.focus }
    : { start: sel.focus, end: sel.anchor };
}

export function isEmptySelection(sel: Selection): boolean {
  return sel.anchor.row === sel.focus.row && sel.anchor.col === sel.focus.col;
}

/** The row as plain text, as drawn (gutter, table label, text). */
export function rowPlainText(row: DisplayRow): string {
  return stripAnsi(`${row.gutter}${row.label ?? ''}${row.text}`);
}

/** Display columns [from, to) of `row` that are selected, or null. */
export function selectedColumns(sel: Selection, row: number): { from: number; to: number } | null {
  const { start, end } = orderSelection(sel);
  if (row < start.row || row > end.row) return null;
  return {
    from: row === start.row ? start.col : 0,
    to: row === end.row ? end.col + 1 : Number.POSITIVE_INFINITY,
  };
}

/** The part of `text` between display columns [from, to). */
export function sliceColumns(text: string, from: number, to: number): string {
  let col = 0;
  let out = '';
  for (const ch of text) {
    const w = textWidth(ch);
    if (col >= from && col + w <= to) out += ch;
    col += w;
    if (col >= to) break;
  }
  return out;
}

/** Splits text into the part before, inside and after display columns [from, to). */
export function splitColumns(text: string, from: number, to: number): [string, string, string] {
  let col = 0;
  const parts: [string, string, string] = ['', '', ''];
  for (const ch of text) {
    const w = textWidth(ch);
    const index = col + w <= from ? 0 : col < to ? 1 : 2;
    parts[index] += ch;
    col += w;
  }
  return parts;
}

/** Lines whose source text can stand for their rows (an answer's Markdown, a question). */
const SOURCE_KINDS = new Set(['user', 'assistant', 'info', 'error', 'tool']);

/** The text to copy for a selection over `rows` (the transcript as drawn). */
export function selectionText(
  sel: Selection,
  rows: readonly DisplayRow[],
  lines: readonly Line[],
  gutter: number,
): string {
  const { start, end } = orderSelection(sel);
  const out: string[] = [];
  let r = start.row;
  while (r <= end.row && r < rows.length) {
    const row = rows[r];
    if (!row) break;
    // The rows of this source line within the transcript.
    let first = r;
    while (first > 0 && rows[first - 1]?.line === row.line) first--;
    let last = r;
    while (last + 1 < rows.length && rows[last + 1]?.line === row.line) last++;
    const line = lines[row.line];
    const whole =
      start.row <= first &&
      (start.row < first || start.col <= gutter) &&
      end.row >= last &&
      (end.row > last || end.col + 1 >= textWidth(rowPlainText(rows[last] ?? row)));
    if (whole && line && SOURCE_KINDS.has(line.kind) && line.text.trim() !== '') {
      out.push(line.text.replace(/\s+$/, ''));
      r = last + 1;
      continue;
    }
    // Part of a line: the rows as shown, gutter left out.
    for (let i = r; i <= Math.min(last, end.row); i++) {
      const span = selectedColumns(sel, i);
      const shown = rows[i];
      if (!span || !shown) continue;
      out.push(
        sliceColumns(rowPlainText(shown), Math.max(span.from, gutter), span.to).replace(/\s+$/, ''),
      );
    }
    r = last + 1;
  }
  return out.join('\n').replace(/^\n+|\n+$/g, '');
}
