// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { describe, expect, it } from 'vitest';
import {
  CommandRegistry,
  EMPTY_EDITOR,
  InputHistory,
  backspace,
  charWidth,
  completeSlash,
  continuationNewline,
  cursorPosition,
  deleteForward,
  deleteToLineEnd,
  deleteToLineStart,
  deleteWordBefore,
  insert,
  lineEnd,
  lineStart,
  moveHorizontal,
  moveVertical,
  parseSlash,
  setText,
  textWidth,
  wordLeft,
  wordRight,
} from '@blackbear/tui';
import type { EditorState } from '@blackbear/tui';

const at = (text: string, cursor: number): EditorState => ({ text, cursor });

describe('editor model', () => {
  it('inserts and deletes Hangul and emoji as single characters', () => {
    const smile = String.fromCodePoint(0x1f600);
    let s = insert(EMPTY_EDITOR, `한글${smile}`);
    expect(s).toEqual({ text: `한글${smile}`, cursor: 3 });
    s = backspace(s);
    expect(s).toEqual({ text: '한글', cursor: 2 });
    s = moveHorizontal(s, -1);
    s = deleteForward(s);
    expect(s).toEqual({ text: '한', cursor: 1 });
  });

  it('normalizes CRLF and tabs on insert', () => {
    expect(insert(EMPTY_EDITOR, 'a\r\nb\tc').text).toBe('a\nb  c');
  });

  it('moves between lines keeping the visual column across wide characters', () => {
    // Cursor after "한글" (4 columns) on line 0 → column 4 of "abcdef" on line 1.
    const s = moveVertical(at('한글한글\nabcdef', 2), 1);
    expect(s && cursorPosition(s)).toEqual({ line: 1, column: 4 });
    // From column 3 of ASCII up into Hangul: lands before the character straddling it.
    const up = moveVertical(at('한글한글\nabcdef', 5 + 3), -1);
    expect(up && cursorPosition(up)).toEqual({ line: 0, column: 1 });
  });

  it('returns null at the first/last line so history can take over', () => {
    expect(moveVertical(at('one\ntwo', 1), -1)).toBeNull();
    expect(moveVertical(at('one\ntwo', 6), 1)).toBeNull();
  });

  it('supports line start/end, word movement and deletion', () => {
    const s = at('const value = 1\nnext line', 9);
    expect(lineStart(s).cursor).toBe(0);
    expect(lineEnd(s).cursor).toBe(15);
    expect(wordLeft(s).cursor).toBe(6);
    expect(wordRight(s).cursor).toBe(11);
    // Cursor 9 sits between "val" and "ue".
    expect(deleteWordBefore(s)).toEqual({ text: 'const ue = 1\nnext line', cursor: 6 });
    expect(deleteToLineStart(s)).toEqual({ text: 'ue = 1\nnext line', cursor: 0 });
    expect(deleteToLineEnd(s)).toEqual({ text: 'const val\nnext line', cursor: 9 });
  });

  it('turns a trailing backslash into a newline on Enter', () => {
    expect(continuationNewline(at('first\\', 6))).toEqual({ text: 'first\n', cursor: 6 });
    expect(continuationNewline(at('no slash', 8))).toBeNull();
  });

  it('measures display width', () => {
    expect(charWidth('a')).toBe(1);
    expect(charWidth('가')).toBe(2);
    expect(charWidth(String.fromCharCode(0x301))).toBe(0); // combining accent
    expect(textWidth('ab한글')).toBe(6);
  });
});

describe('input history', () => {
  it('navigates entries and restores the unsent draft', () => {
    const h = new InputHistory();
    h.push('first');
    h.push('second');
    h.push('second'); // consecutive duplicate ignored
    expect(h.previous('draft')).toBe('second');
    expect(h.previous('second')).toBe('first');
    expect(h.previous('first')).toBeNull();
    expect(h.next()).toBe('second');
    expect(h.next()).toBe('draft');
    expect(h.next()).toBeNull();
  });
});

describe('slash commands', () => {
  const registry = new CommandRegistry<null>([
    { name: 'model', description: '', run: () => undefined },
    { name: 'mode', description: '', run: () => undefined },
    { name: 'sessions', description: '', run: () => undefined },
    { name: 'exit', aliases: ['quit'], description: '', run: () => undefined },
  ]);

  it('parses commands and arguments; // escapes a literal slash', () => {
    expect(parseSlash('/Model  qwen-32b ')).toEqual({ name: 'model', args: 'qwen-32b' });
    expect(parseSlash('/exit')).toEqual({ name: 'exit', args: '' });
    expect(parseSlash('//not a command')).toBeNull();
    expect(parseSlash('hello /model')).toBeNull();
  });

  it('completes unique and common prefixes', () => {
    expect(completeSlash(registry, '/s')).toBe('/sessions ');
    expect(completeSlash(registry, '/m')).toBe('/mode');
    expect(completeSlash(registry, '/mode')).toBeNull();
    expect(completeSlash(registry, '/zz')).toBeNull();
    expect(completeSlash(registry, 'plain text')).toBeNull();
  });

  it('finds aliases and rejects duplicates', () => {
    expect(registry.find('quit')?.name).toBe('exit');
    expect(() =>
      registry.register({ name: 'quit', description: '', run: () => undefined }),
    ).toThrow();
  });

  it('reports unknown commands instead of sending them to the model', async () => {
    const printed: string[] = [];
    await registry.dispatch({ name: 'nope', args: '' }, null, {
      print: (_k, t) => printed.push(t),
      exit: () => undefined,
      table: () => undefined,
      ask: () => Promise.resolve(),
      task: (_label, work) => work(new AbortController().signal),
    });
    expect(printed[0]).toContain('/nope');
  });

  it('setText puts the cursor at the end', () => {
    expect(setText('abc')).toEqual({ text: 'abc', cursor: 3 });
  });
});
