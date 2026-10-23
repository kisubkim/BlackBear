// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { describe, expect, it } from 'vitest';
import {
  CommandRegistry,
  computeLiveLayout,
  maxLiveHeight,
  moveSelection,
  slashPopup,
  tailToRows,
} from '@blackbear/tui';

const base = { rows: 24, columns: 80, fixedRows: 4, streaming: '' };

describe('pinned live layout', () => {
  it('fills the screen below the banner so the input starts at the bottom', () => {
    // First render: reserved = rows - 1, banner (3 rows) printed above.
    const l = computeLiveLayout({ ...base, reserved: 23, newStaticRows: 3 });
    expect(l.height).toBe(20);
    expect(l.pad).toBe(16);
    // banner + live region + Ink's trailing newline = exactly the screen.
    expect(3 + l.height + 1).toBe(24);
  });

  it('keeps its height when content shrinks, so the input does not float up', () => {
    const open = computeLiveLayout({ ...base, reserved: 20, newStaticRows: 0, fixedRows: 12 });
    const closed = computeLiveLayout({ ...base, reserved: open.height, newStaticRows: 0 });
    expect(closed.height).toBe(open.height);
    expect(closed.pad).toBe(open.height - 4);
  });

  it('gives reserved space to new scrollback output', () => {
    const l = computeLiveLayout({ ...base, reserved: 20, newStaticRows: 5 });
    expect(l.height).toBe(15);
    const full = computeLiveLayout({ ...base, reserved: 4, newStaticRows: 10 });
    expect(full).toMatchObject({ height: 4, pad: 0 });
  });

  it('never reaches the terminal height (Ink would redraw the whole screen)', () => {
    const l = computeLiveLayout({
      ...base,
      reserved: 23,
      newStaticRows: 0,
      streaming: Array.from({ length: 100 }, (_, i) => `line ${i}`).join('\n'),
    });
    expect(l.height).toBe(maxLiveHeight(24));
    expect(l.height).toBeLessThan(24);
    expect(l.streamText.endsWith('line 99')).toBe(true);
    expect(l.streamRows).toBe(23 - 4);
  });

  it('keeps the tail of streamed text that fits', () => {
    expect(tailToRows('a\nb\nc', 80, 2)).toEqual({ text: 'b\nc', rows: 2 });
    expect(tailToRows('x'.repeat(50), 10, 2).text).toHaveLength(19);
    expect(tailToRows('anything', 80, 0)).toEqual({ text: '', rows: 0 });
  });
});

describe('slash popup', () => {
  const registry = new CommandRegistry<null>(
    ['help', 'new', 'model', 'mode', 'sessions', 'resume', 'exit'].map((name) => ({
      name,
      description: `${name} desc`,
      run: () => undefined,
    })),
  );

  it('lists all commands for a lone slash and filters by prefix', () => {
    expect(slashPopup(registry, '/', 0, null)?.items).toHaveLength(7);
    expect(slashPopup(registry, '/mo', 0, null)?.items.map((i) => i.key)).toEqual([
      'model',
      'mode',
    ]);
    expect(slashPopup(registry, '/zz', 0, null)).toBeNull();
    expect(slashPopup(registry, '/model gpt', 0, null)).toBeNull();
    expect(slashPopup(registry, 'hello', 0, null)).toBeNull();
  });

  it('scrolls a window around the selection and wraps on up/down', () => {
    const popup = slashPopup(registry, '/', 6, null, 4);
    expect(popup?.visible.map((i) => i.key)).toEqual(['mode', 'sessions', 'resume', 'exit']);
    expect(popup && moveSelection(popup, 1)).toBe(0);
    const top = slashPopup(registry, '/', 0, null, 4);
    expect(top && moveSelection(top, -1)).toBe(6);
  });

  it('clamps a stale selection after filtering', () => {
    expect(slashPopup(registry, '/mo', 5, null)?.selected).toBe(1);
  });
});
