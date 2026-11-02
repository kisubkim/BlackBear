// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { describe, expect, it } from 'vitest';
import {
  CommandRegistry,
  TranscriptRows,
  lineRows,
  moveSelection,
  slashPopup,
  stickyPrompt,
  viewport,
} from '@blackbear/tui';
import type { Line } from '@blackbear/tui';

describe('transcript rows', () => {
  it('puts a blank row and a prefix before messages, with a hanging indent', () => {
    const rows = lineRows({ id: 1, kind: 'assistant', text: 'aaaa bbbb cccc' }, 0, 11, []);
    expect(rows.map((r) => [r.gutter, r.text, r.tone])).toEqual([
      ['', '', 'blank'],
      ['✦ ', 'aaaa bbbb', 'assistant'],
      ['  ', 'cccc', 'assistant'],
    ]);
    // Indentation inside the message (e.g. code) survives wrapping.
    const code = lineRows({ id: 3, kind: 'assistant', text: 'x\n    indented' }, 0, 40, []);
    expect(code[2]?.text).toBe('    indented');
    const user = lineRows({ id: 2, kind: 'user', text: '질문' }, 3, 40, []);
    expect(user[1]).toMatchObject({ gutter: '❯ ', text: '질문', userStart: true, line: 3 });
  });

  it('indents notices like message text, keeping their own indentation', () => {
    const rows = lineRows(
      { id: 4, kind: 'info', text: '상태\n  모델 x\naaaa bbbb ccc' },
      0,
      12,
      [],
    );
    expect(rows.map((r) => [r.gutter, r.text])).toEqual([
      ['  ', '상태'],
      ['  ', '  모델 x'],
      ['  ', 'aaaa bbbb '],
      ['  ', 'ccc'],
    ]);
  });

  it('reuses rows of unchanged lines and rebuilds them on a width change', () => {
    const t = new TranscriptRows();
    const lines: Line[] = [{ id: 1, kind: 'info', text: 'x'.repeat(30) }];
    const a = t.build(lines, 20, []);
    expect(a).toHaveLength(2);
    expect(t.build(lines, 20, [])[0]).toBe(a[0]);
    expect(t.build(lines, 40, [])).toHaveLength(1);
  });
});

describe('viewport', () => {
  const rows = Array.from({ length: 30 }, (_, i) => ({
    key: String(i),
    gutter: '',
    text: `r${i}`,
    tone: 'info' as const,
    line: i,
    userStart: false,
  }));

  it('follows the end, or keeps an absolute top while scrolled up', () => {
    expect(viewport(rows, 10, true, 0)).toMatchObject({ top: 20, below: 0 });
    const up = viewport(rows, 10, false, 5);
    expect(up.top).toBe(5);
    expect(up.rows[0]?.text).toBe('r5');
    expect(up.below).toBe(15);
    expect(viewport(rows, 10, false, 99).top).toBe(20); // clamped
    expect(viewport(rows.slice(0, 3), 10, true, 0)).toMatchObject({ top: 0, below: 0 });
  });
});

describe('sticky prompt', () => {
  const lines: Line[] = [
    { id: 1, kind: 'user', text: '첫 질문' },
    { id: 2, kind: 'assistant', text: Array.from({ length: 10 }, (_, i) => `줄 ${i}`).join('\n') },
  ];
  const all = new TranscriptRows().build(lines, 40, []);

  it('shows the prompt the visible answer belongs to once it scrolled off', () => {
    expect(stickyPrompt(all, lines, 0)).toBeNull(); // prompt's blank row + prompt visible
    expect(stickyPrompt(all, lines, 1)).toBeNull(); // prompt itself at the top
    expect(stickyPrompt(all, lines, 5)?.text).toBe('첫 질문');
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

  it('opens the choice list for commands that have one instead of running them', () => {
    const withChoices = new CommandRegistry<null>([
      {
        name: 'model',
        description: '',
        complete: () => [{ value: 'a', label: 'a' }],
        run: () => undefined,
      },
    ]);
    expect(slashPopup(withChoices, '/mod', 0, null)?.items[0]).toMatchObject({
      run: null,
      fill: '/model ',
    });
  });
});
