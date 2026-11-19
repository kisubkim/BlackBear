// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { describe, expect, it } from 'vitest';
import { KeyParser } from '@blackbear/tui';
import type { Key } from '@blackbear/tui';

const ESC = '\x1b';
const parse = (...chunks: string[]): Key[] => {
  const p = new KeyParser();
  return chunks.flatMap((c) => p.feed(c));
};

describe('KeyParser: common keys', () => {
  it.each<[string, string, Key]>([
    ['Enter (CR)', '\r', { type: 'enter' }],
    ['Ctrl+J', '\n', { type: 'newline' }],
    ['Alt+Enter', `${ESC}\r`, { type: 'newline' }],
    ['Shift+Enter (kitty)', `${ESC}[13;2u`, { type: 'newline' }],
    ['Ctrl+Enter (kitty)', `${ESC}[13;5u`, { type: 'newline' }],
    ['Shift+Enter (modifyOtherKeys)', `${ESC}[27;2;13~`, { type: 'newline' }],
    ['Alt+V', `${ESC}v`, { type: 'paste-image' }],
    ['Tab', '\t', { type: 'tab' }],
    ['Shift+Tab', `${ESC}[Z`, { type: 'shift-tab' }],
    ['Backspace (DEL)', '\x7f', { type: 'backspace' }],
    ['Backspace (BS)', '\x08', { type: 'backspace' }],
    ['Ctrl+W', '\x17', { type: 'delete-word' }],
    ['Alt+Backspace', `${ESC}\x7f`, { type: 'delete-word' }],
    ['Escape', ESC, { type: 'escape' }],
    ['Ctrl+C', '\x03', { type: 'ctrl', key: 'c' }],
    ['Ctrl+A', '\x01', { type: 'ctrl', key: 'a' }],
    ['Ctrl+U', '\x15', { type: 'ctrl', key: 'u' }],
  ])('%s', (_name, data, key) => {
    expect(parse(data)).toEqual([key]);
  });
});

describe('KeyParser: xterm / Linux terminal sequences', () => {
  it.each<[string, string, Key]>([
    ['Up', `${ESC}[A`, { type: 'move', to: 'up' }],
    ['Down', `${ESC}[B`, { type: 'move', to: 'down' }],
    ['Right', `${ESC}[C`, { type: 'move', to: 'right' }],
    ['Left', `${ESC}[D`, { type: 'move', to: 'left' }],
    ['Up (application mode)', `${ESC}OA`, { type: 'move', to: 'up' }],
    ['Home', `${ESC}[H`, { type: 'move', to: 'home' }],
    ['End', `${ESC}[F`, { type: 'move', to: 'end' }],
    ['Home (SS3)', `${ESC}OH`, { type: 'move', to: 'home' }],
    ['End (SS3)', `${ESC}OF`, { type: 'move', to: 'end' }],
    ['Delete', `${ESC}[3~`, { type: 'delete' }],
    ['Ctrl+Left', `${ESC}[1;5D`, { type: 'move', to: 'word-left' }],
    ['Ctrl+Right', `${ESC}[1;5C`, { type: 'move', to: 'word-right' }],
    ['Alt+b', `${ESC}b`, { type: 'move', to: 'word-left' }],
    ['Alt+f', `${ESC}f`, { type: 'move', to: 'word-right' }],
  ])('%s', (_name, data, key) => {
    expect(parse(data)).toEqual([key]);
  });
});

describe('KeyParser: Windows Terminal / conhost (libuv VT translation)', () => {
  it.each<[string, string, Key]>([
    ['Home (rxvt style)', `${ESC}[1~`, { type: 'move', to: 'home' }],
    ['End (rxvt style)', `${ESC}[4~`, { type: 'move', to: 'end' }],
    ['Home (alt)', `${ESC}[7~`, { type: 'move', to: 'home' }],
    ['End (alt)', `${ESC}[8~`, { type: 'move', to: 'end' }],
    ['Alt+Left', `${ESC}[1;3D`, { type: 'move', to: 'word-left' }],
    ['Delete with modifier', `${ESC}[3;5~`, { type: 'delete' }],
    ['Enter', '\r', { type: 'enter' }],
    ['Backspace', '\x08', { type: 'backspace' }],
  ])('%s', (_name, data, key) => {
    expect(parse(data)).toEqual([key]);
  });

  it('ignores unknown keys (Insert) instead of inserting garbage', () => {
    expect(parse(`${ESC}[2~`)).toEqual([{ type: 'unknown', sequence: `${ESC}[2~` }]);
  });

  it('parses function keys in SS3, CSI and VT220 forms', () => {
    expect(parse(`${ESC}OQ`)).toEqual([{ type: 'function', n: 2 }]); // Windows Terminal, xterm
    expect(parse(`${ESC}[1;5Q`)).toEqual([{ type: 'function', n: 2 }]); // with a modifier
    expect(parse(`${ESC}[12~`)).toEqual([{ type: 'function', n: 2 }]); // VT220 / rxvt
    expect(parse(`${ESC}[15~${ESC}[24~`)).toEqual([
      { type: 'function', n: 5 },
      { type: 'function', n: 12 },
    ]);
  });
});

describe('KeyParser: text and paste', () => {
  it('passes Hangul committed by the IME as text', () => {
    expect(parse('안녕하세요')).toEqual([{ type: 'text', text: '안녕하세요' }]);
  });

  it('splits text and keys in one chunk', () => {
    expect(parse(`ab${ESC}[Dc\r`)).toEqual([
      { type: 'text', text: 'ab' },
      { type: 'move', to: 'left' },
      { type: 'text', text: 'c' },
      { type: 'enter' },
    ]);
  });

  it('handles bracketed paste, keeping newlines and not submitting', () => {
    expect(parse(`${ESC}[200~line1\r\nline2\r${ESC}[201~`)).toEqual([
      { type: 'paste', text: 'line1\nline2\n' },
    ]);
  });

  it('handles bracketed paste split across chunks, even inside the markers', () => {
    expect(parse(`${ESC}[20`, '0~hello ', 'world', `${ESC}[2`, '01~', '\r')).toEqual([
      { type: 'paste', text: 'hello world' },
      { type: 'enter' },
    ]);
  });

  it('treats a multi-line chunk as paste when the terminal lacks bracketed paste', () => {
    expect(parse('first\r\nsecond\r\nthird')).toEqual([
      { type: 'paste', text: 'first\nsecond\nthird' },
    ]);
  });

  it('waits for the rest of a split escape sequence', () => {
    expect(parse(`${ESC}[1;`, '5D')).toEqual([{ type: 'move', to: 'word-left' }]);
  });
});

describe('KeyParser: mouse and paging', () => {
  it('parses SGR mouse wheel, press and release', () => {
    expect(parse('\x1b[<64;10;5M')).toEqual([{ type: 'mouse', action: 'wheel-up', x: 10, y: 5 }]);
    expect(parse('\x1b[<65;1;1M')).toEqual([{ type: 'mouse', action: 'wheel-down', x: 1, y: 1 }]);
    expect(parse('\x1b[<0;12;30M', '\x1b[<0;12;30m')).toEqual([
      { type: 'mouse', action: 'press', x: 12, y: 30 },
      { type: 'mouse', action: 'release', x: 12, y: 30 },
    ]);
  });

  it('waits for a mouse report split across chunks', () => {
    expect(parse('\x1b[<64;1', '0;5M')).toEqual([
      { type: 'mouse', action: 'wheel-up', x: 10, y: 5 },
    ]);
  });

  it('parses PgUp and PgDn', () => {
    expect(parse('\x1b[5~', '\x1b[6~')).toEqual([
      { type: 'page', direction: 'up' },
      { type: 'page', direction: 'down' },
    ]);
  });
});
