// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { describe, expect, it } from 'vitest';
import { GUTTER, mouseKey, selectionText, sliceColumns, splitColumns } from '@blackbear/tui';
import type { DisplayRow, Line } from '@blackbear/tui';

const row = (line: number, gutter: string, text: string, i: number): DisplayRow => ({
  key: `r${i}`,
  gutter,
  text,
  tone: 'assistant',
  line,
  userStart: false,
});

// An answer whose Markdown source differs from what is drawn (bold, wrapped).
const lines: Line[] = [
  { id: 1, kind: 'user', text: '질문입니다' },
  { id: 2, kind: 'assistant', text: '**굵은** 첫 문장이 길어서\n둘째 줄' },
];
const rows: DisplayRow[] = [
  row(0, '› ', '질문입니다', 0),
  row(1, '✦ ', '\u001b[1m굵은\u001b[22m 첫 문장이', 1),
  row(1, '  ', '길어서', 2),
  row(1, '  ', '둘째 줄', 3),
];

describe('selecting text to copy', () => {
  it('copies whole lines as their original text', () => {
    const text = selectionText(
      { anchor: { row: 0, col: 0 }, focus: { row: 3, col: 50 } },
      rows,
      lines,
      GUTTER,
    );
    expect(text).toBe('질문입니다\n**굵은** 첫 문장이 길어서\n둘째 줄');
  });

  it('copies part of a line as shown, without the gutter or styling', () => {
    // From "첫" on row 1 (columns: "✦ " 2 + "굵은 " 5 = 7) to the end of row 2.
    const text = selectionText(
      { anchor: { row: 2, col: 20 }, focus: { row: 1, col: 7 } },
      rows,
      lines,
      GUTTER,
    );
    expect(text).toBe('첫 문장이\n길어서');
  });

  it('cuts by display columns (Hangul is two columns wide)', () => {
    expect(sliceColumns('가나다abc', 2, 7)).toBe('나다a');
    expect(splitColumns('가나다', 2, 4)).toEqual(['가', '나', '다']);
  });

  it('reads mouse drags (button held, mode 1002)', () => {
    expect(mouseKey(0, 3, 4, 'M')).toEqual({ type: 'mouse', action: 'press', x: 3, y: 4 });
    expect(mouseKey(32, 5, 4, 'M')).toEqual({ type: 'mouse', action: 'drag', x: 5, y: 4 });
    expect(mouseKey(0, 5, 4, 'm')).toEqual({ type: 'mouse', action: 'release', x: 5, y: 4 });
  });
});
