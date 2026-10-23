// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { cursorPosition, lines } from './editor.js';
import type { EditorState } from './editor.js';
import { charWidth } from './width.js';

/** Width of the editor's line prefix ("› " or two spaces). */
export const EDITOR_PREFIX_WIDTH = 2;

/** Terminal rows a single logical line occupies when wrapped at `columns`. */
export function wrappedRows(text: string, columns: number): number {
  let rows = 1;
  let col = 0;
  for (const ch of text) {
    const w = charWidth(ch);
    // A wide character that does not fit moves to the next row as a whole.
    if (col + w > columns) {
      rows++;
      col = 0;
    }
    col += w;
  }
  return rows;
}

/** Row/column reached after writing `text` from column 0, wrapping at `columns`. */
function endPosition(text: string, columns: number): { row: number; col: number } {
  let row = 0;
  let col = 0;
  for (const ch of text) {
    const w = charWidth(ch);
    if (col + w > columns) {
      row++;
      col = 0;
    }
    col += w;
  }
  if (col >= columns) return { row: row + 1, col: 0 };
  return { row, col };
}

/**
 * Where the real terminal cursor must be so IME composition appears at the
 * editor cursor, relative to the top of Ink's live (non-static) output.
 * `rowsBefore` is the number of terminal rows rendered above the editor.
 */
export function editorCursorPosition(
  state: EditorState,
  columns: number,
  rowsBefore: number,
): { x: number; y: number } {
  const cols = Math.max(EDITOR_PREFIX_WIDTH + 1, columns);
  const all = lines(state);
  const { line, column } = cursorPosition(state);
  const pad = ' '.repeat(EDITOR_PREFIX_WIDTH);
  let y = rowsBefore;
  for (let i = 0; i < line; i++) y += wrappedRows(pad + (all[i] ?? ''), cols);
  const before = Array.from(all[line] ?? '')
    .slice(0, column)
    .join('');
  const end = endPosition(pad + before, cols);
  return { x: end.col, y: y + end.row };
}

/** Rows used by a block of (possibly multi-line) text. */
export function textRows(text: string, columns: number): number {
  return text.split('\n').reduce((sum, l) => sum + wrappedRows(l, Math.max(1, columns)), 0);
}
