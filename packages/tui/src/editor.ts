// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { charWidth } from './width.js';

/**
 * Immutable multi-line editor model. `cursor` counts code points (not UTF-16
 * units), so Hangul and emoji move as one character.
 */
export interface EditorState {
  text: string;
  cursor: number;
}

export const EMPTY_EDITOR: EditorState = { text: '', cursor: 0 };

const chars = (text: string): string[] => Array.from(text);

function make(cs: string[], cursor: number): EditorState {
  return { text: cs.join(''), cursor: Math.max(0, Math.min(cursor, cs.length)) };
}

export function setText(text: string): EditorState {
  return { text, cursor: chars(text).length };
}

export function insert(state: EditorState, text: string): EditorState {
  const cs = chars(state.text);
  const add = chars(text.replace(/\r\n?/g, '\n').replace(/\t/g, '  '));
  cs.splice(state.cursor, 0, ...add);
  return make(cs, state.cursor + add.length);
}

export function backspace(state: EditorState): EditorState {
  if (state.cursor === 0) return state;
  const cs = chars(state.text);
  cs.splice(state.cursor - 1, 1);
  return make(cs, state.cursor - 1);
}

export function deleteForward(state: EditorState): EditorState {
  const cs = chars(state.text);
  if (state.cursor >= cs.length) return state;
  cs.splice(state.cursor, 1);
  return make(cs, state.cursor);
}

/** Line/column of the cursor (column in code points). */
export function cursorPosition(state: EditorState): { line: number; column: number } {
  const before = chars(state.text).slice(0, state.cursor);
  let line = 0;
  let column = 0;
  for (const c of before) {
    if (c === '\n') {
      line++;
      column = 0;
    } else column++;
  }
  return { line, column };
}

export function lines(state: EditorState): string[] {
  return state.text.split('\n');
}

function lineStarts(cs: string[]): number[] {
  const starts = [0];
  cs.forEach((c, i) => {
    if (c === '\n') starts.push(i + 1);
  });
  return starts;
}

function columnWidth(line: string[], column: number): number {
  return line.slice(0, column).reduce((w, c) => w + charWidth(c), 0);
}

/** Column whose display offset is closest to `width` without exceeding it. */
function columnAtWidth(line: string[], width: number): number {
  let w = 0;
  for (let i = 0; i < line.length; i++) {
    const next = w + charWidth(line[i] as string);
    if (next > width) return i;
    w = next;
  }
  return line.length;
}

/**
 * Moves the cursor one line up or down, keeping the visual column (so moving
 * between Hangul and ASCII lines lands where the eye expects). Returns null at
 * the first/last line, where the caller switches to input history.
 */
export function moveVertical(state: EditorState, delta: -1 | 1): EditorState | null {
  const cs = chars(state.text);
  const starts = lineStarts(cs);
  const { line, column } = cursorPosition(state);
  const target = line + delta;
  if (target < 0 || target >= starts.length) return null;
  const lineChars = (n: number): string[] =>
    cs.slice(starts[n], n + 1 < starts.length ? (starts[n + 1] as number) - 1 : cs.length);
  const width = columnWidth(lineChars(line), column);
  return make(cs, (starts[target] as number) + columnAtWidth(lineChars(target), width));
}

export function moveHorizontal(state: EditorState, delta: -1 | 1): EditorState {
  return make(chars(state.text), state.cursor + delta);
}

export function lineStart(state: EditorState): EditorState {
  const { column } = cursorPosition(state);
  return { ...state, cursor: state.cursor - column };
}

export function lineEnd(state: EditorState): EditorState {
  const cs = chars(state.text);
  let i = state.cursor;
  while (i < cs.length && cs[i] !== '\n') i++;
  return make(cs, i);
}

const isWordChar = (c: string | undefined): boolean => c !== undefined && /[\p{L}\p{N}_]/u.test(c);

export function wordLeft(state: EditorState): EditorState {
  const cs = chars(state.text);
  let i = state.cursor;
  while (i > 0 && !isWordChar(cs[i - 1])) i--;
  while (i > 0 && isWordChar(cs[i - 1])) i--;
  return make(cs, i);
}

export function wordRight(state: EditorState): EditorState {
  const cs = chars(state.text);
  let i = state.cursor;
  while (i < cs.length && !isWordChar(cs[i])) i++;
  while (i < cs.length && isWordChar(cs[i])) i++;
  return make(cs, i);
}

export function deleteWordBefore(state: EditorState): EditorState {
  const target = wordLeft(state).cursor;
  const cs = chars(state.text);
  cs.splice(target, state.cursor - target);
  return make(cs, target);
}

/** Ctrl+U: delete from line start to cursor. */
export function deleteToLineStart(state: EditorState): EditorState {
  const start = lineStart(state).cursor;
  const cs = chars(state.text);
  cs.splice(start, state.cursor - start);
  return make(cs, start);
}

/** Ctrl+K: delete from cursor to line end. */
export function deleteToLineEnd(state: EditorState): EditorState {
  const end = lineEnd(state).cursor;
  const cs = chars(state.text);
  cs.splice(state.cursor, end - state.cursor);
  return make(cs, state.cursor);
}

/**
 * Enter submits, except when the current line ends with a backslash right
 * before the cursor: then the backslash becomes a newline (portable way to
 * type multi-line input in terminals without Alt+Enter).
 */
export function continuationNewline(state: EditorState): EditorState | null {
  const cs = chars(state.text);
  if (state.cursor === 0 || cs[state.cursor - 1] !== '\\') return null;
  cs.splice(state.cursor - 1, 1, '\n');
  return make(cs, state.cursor);
}

/** Previously submitted inputs; navigation keeps the unsent draft. */
export class InputHistory {
  private readonly entries: string[] = [];
  private index = 0;
  private draft = '';

  constructor(private readonly max = 100) {}

  push(text: string): void {
    if (text.trim() !== '' && this.entries.at(-1) !== text) {
      this.entries.push(text);
      if (this.entries.length > this.max) this.entries.shift();
    }
    this.index = this.entries.length;
    this.draft = '';
  }

  /** Older entry, or null when there is none. */
  previous(current: string): string | null {
    if (this.index === 0) return null;
    if (this.index === this.entries.length) this.draft = current;
    this.index--;
    return this.entries[this.index] ?? null;
  }

  /** Newer entry; past the newest returns the draft. */
  next(): string | null {
    if (this.index >= this.entries.length) return null;
    this.index++;
    return this.index === this.entries.length ? this.draft : (this.entries[this.index] ?? null);
  }
}
