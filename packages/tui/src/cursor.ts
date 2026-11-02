// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import wrapAnsi from 'wrap-ansi';
import { cursorPosition, lines } from './editor.js';
import type { EditorState } from './editor.js';
import { charWidth } from './width.js';

/** Width of the editor's line prefix ("❯ " or two spaces). */
export const EDITOR_PREFIX_WIDTH = 2;

/**
 * Wraps text exactly like Ink's `<Text wrap="wrap">` (word wrap, long words
 * broken, spaces kept), so row counts and cursor positions match the screen.
 */
export function wrapLikeInk(text: string, columns: number): string {
  return wrapAnsi(text, Math.max(1, columns), { trim: false, hard: true });
}

/** Terminal rows `text` (possibly multi-line) occupies when rendered by Ink at `columns`. */
export function wrappedRows(text: string, columns: number): number {
  return wrapLikeInk(text, columns).split('\n').length;
}

/** Rows used by a block of (possibly multi-line) text. */
export function textRows(text: string, columns: number): number {
  return wrappedRows(text, columns);
}

/** The editor line as EditorView renders it: prefix, text, and the cursor block at the end. */
function renderedLine(text: string, index: number, cursorAtEnd: boolean): string {
  return `${index === 0 ? '❯ ' : '  '}${text}${cursorAtEnd ? ' ' : ''}`;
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
  let y = rowsBefore;
  for (let i = 0; i < line; i++) y += wrappedRows(renderedLine(all[i] ?? '', i, false), cols);

  const text = all[line] ?? '';
  const atEnd = column >= Array.from(text).length;
  // The empty editor shows a placeholder after the cursor; only the prefix matters for position.
  const rendered = renderedLine(state.text === '' ? '' : text, line, atEnd);
  const target = EDITOR_PREFIX_WIDTH + column; // code-point index of the cursor cell
  let row = 0;
  let x = 0;
  let index = 0;
  // Wrapping only inserts line breaks (trim is off), so walking the wrapped
  // string maps the cursor's character index to a row and column.
  for (const ch of wrapLikeInk(rendered, cols)) {
    if (ch === '\n') {
      row++;
      x = 0;
      continue;
    }
    if (index === target) break;
    x += charWidth(ch);
    index++;
  }
  return { x, y: y + row };
}
