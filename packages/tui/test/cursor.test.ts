// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { describe, expect, it } from 'vitest';
import { editorCursorPosition, textRows, wrappedRows } from '@blackbear/tui';

const at = (text: string, cursor: number) => ({ text, cursor });

describe('real cursor position for IME', () => {
  it('sits right after the prompt on an empty editor', () => {
    expect(editorCursorPosition(at('', 0), 80, 0)).toEqual({ x: 2, y: 0 });
  });

  it('counts Hangul as two columns', () => {
    expect(editorCursorPosition(at('한글ab', 2), 80, 0)).toEqual({ x: 6, y: 0 });
    expect(editorCursorPosition(at('한글ab', 4), 80, 0)).toEqual({ x: 8, y: 0 });
  });

  it('follows the cursor onto later lines and below other output', () => {
    expect(editorCursorPosition(at('첫 줄\n둘', 6), 80, 3)).toEqual({ x: 4, y: 4 });
  });

  it('accounts for wrapped lines', () => {
    // Prefix (2) + 18 ASCII = 20 columns: exactly one full row at width 10 → cursor on row 2, col 0.
    expect(editorCursorPosition(at('a'.repeat(18), 18), 10, 0)).toEqual({ x: 0, y: 2 });
    // A wide character that does not fit wraps as a whole.
    expect(wrappedRows('  12345678한', 10)).toBe(2);
    // Ink wraps by word: the whole word moves down and the cursor block after it wraps once more.
    expect(editorCursorPosition(at('12345678한', 9), 10, 0)).toEqual({ x: 0, y: 2 });
    // A space lets the second word move down on its own.
    expect(editorCursorPosition(at('abc defghij', 11), 10, 0)).toEqual({ x: 7, y: 1 });
    // Earlier wrapped lines push the cursor line down.
    expect(editorCursorPosition(at(`${'b'.repeat(15)}\nc`, 17), 10, 0)).toEqual({ x: 3, y: 2 });
  });

  it('measures rows of streamed text above the editor', () => {
    expect(textRows('one\ntwo', 80)).toBe(2);
    expect(textRows('가'.repeat(10), 10)).toBe(2);
  });
});
