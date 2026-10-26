// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { describe, expect, it } from 'vitest';
import type { SessionSummary } from '@blackbear/session';
import { browserPage, browserRows, filteredSessions, moveBrowser } from '@blackbear/tui';
import type { SessionBrowserState } from '@blackbear/tui';

function summary(n: number, sameWorkspace = true): SessionSummary {
  return {
    id: `${String(n).padStart(4, '0')}abcdef12`,
    title: `대화 ${n}`,
    createdAt: new Date(0),
    updatedAt: new Date(0),
    model: 'm',
    mode: 'manual',
    messageCount: n,
    cwdLabel: sameWorkspace ? 'work' : 'other',
    sameWorkspace,
    preview: `질문 ${n}`,
  };
}

const state = (count: number, selected = 0, filter = ''): SessionBrowserState => ({
  sessions: Array.from({ length: count }, (_, i) => summary(i + 1, i % 2 === 0)),
  filter,
  selected,
});

describe('session browser (Ctrl+R)', () => {
  it('fills exactly the given height with a title, a rule and two rows per item', () => {
    const rows = browserRows(state(3), 12, 80);
    expect(rows).toHaveLength(12);
    expect(rows[0]?.text).toContain('이어갈 세션 · 3/3개');
    expect(rows[1]?.tone).toBe('rule');
    expect(rows[2]).toMatchObject({ tone: 'selected', index: 0 });
    expect(rows[2]?.text).toMatch(/^› ★ /);
    expect(rows[3]).toMatchObject({ tone: 'detail', index: 0 });
    expect(rows[3]?.text).toContain('0001abcd · 마지막 질문: 질문 1');
    // Another folder: no star.
    expect(rows[4]?.text).toMatch(/^ {4}\d/);
    expect(rows.slice(8).every((r) => r.tone === 'empty')).toBe(true);
  });

  it('scrolls to keep the selection visible and clamps moves', () => {
    expect(browserPage(12)).toBe(5);
    const rows = browserRows(state(20, 12), 12, 80);
    const items = rows.filter((r) => r.tone === 'selected' || r.tone === 'item');
    expect(items.map((r) => r.index)).toEqual([8, 9, 10, 11, 12]);
    expect(moveBrowser(state(20, 18), 5).selected).toBe(19);
    expect(moveBrowser(state(20, 2), -Infinity).selected).toBe(0);
  });

  it('filters by title, last question, folder or id', () => {
    expect(filteredSessions(state(12, 0, '대화 1')).map((s) => s.title)).toEqual([
      '대화 1',
      '대화 10',
      '대화 11',
      '대화 12',
    ]);
    expect(filteredSessions(state(4, 0, 'OTHER'))).toHaveLength(2);
    expect(filteredSessions(state(4, 0, '0003'))).toHaveLength(1);
    expect(browserRows(state(2, 0, '없음'), 5, 80)[2]?.text).toContain('찾는 세션이 없습니다');
  });
});
