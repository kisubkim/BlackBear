// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import type { SessionSummary } from '@blackbear/session';
import { padToWidth, truncateToWidth } from './width.js';

/**
 * Sessions offered by the `/resume ` list above the input: the most recent of
 * this workspace only. Ctrl+R opens all of them in the conversation area.
 */
export const RESUME_POPUP_ITEMS = 2;
/** Sessions loaded into the full list. */
export const SESSION_BROWSER_LIMIT = 200;
/** Rows above the items: title and rule. */
const BROWSER_HEAD_ROWS = 2;
/** Every item takes two rows: time, size, folder and title; then id and last question. */
const ITEM_ROWS = 2;

export function formatTime(d: Date): string {
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export interface SessionBrowserState {
  sessions: readonly SessionSummary[];
  /** Typed text narrowing the list (title, last question, folder or id). */
  filter: string;
  /** Index into the filtered list. */
  selected: number;
}

export type BrowserTone = 'title' | 'rule' | 'item' | 'selected' | 'detail' | 'empty';

export interface BrowserRow {
  text: string;
  tone: BrowserTone;
  /** Index into the filtered list for item rows (for mouse clicks). */
  index?: number;
}

export function filteredSessions(state: SessionBrowserState): readonly SessionSummary[] {
  const needle = state.filter.trim().toLowerCase();
  if (needle === '') return state.sessions;
  return state.sessions.filter(
    (s) =>
      s.id.startsWith(needle) ||
      s.title.toLowerCase().includes(needle) ||
      s.preview.toLowerCase().includes(needle) ||
      s.cwdLabel.toLowerCase().includes(needle),
  );
}

/** Selection after moving by `delta` items, clamped to the list (no wrap-around on pages). */
export function moveBrowser(state: SessionBrowserState, delta: number): SessionBrowserState {
  const count = filteredSessions(state).length;
  if (count === 0) return state;
  return { ...state, selected: Math.min(count - 1, Math.max(0, state.selected + delta)) };
}

/** Items visible at once in `height` rows. */
export function browserPage(height: number): number {
  return Math.max(1, Math.floor((height - BROWSER_HEAD_ROWS) / ITEM_ROWS));
}

/**
 * Exactly `height` rows: a title with the count and filter, a rule, then the
 * items around the selection. Sessions of this workspace are marked with ★.
 */
export function browserRows(
  state: SessionBrowserState,
  height: number,
  columns: number,
  currentId?: string,
): BrowserRow[] {
  const width = Math.max(1, columns - 1);
  const items = filteredSessions(state);
  const filter = state.filter === '' ? '입력해서 찾기' : `찾기: ${state.filter}`;
  const rows: BrowserRow[] = [
    {
      text: truncateToWidth(
        `이어갈 세션 · ${items.length}/${state.sessions.length}개 · ★ 이 작업 폴더 · ${filter}`,
        width,
      ),
      tone: 'title',
    },
    { text: '─'.repeat(width), tone: 'rule' },
  ];
  if (items.length === 0) {
    rows.push({
      text: state.sessions.length === 0 ? '  저장된 세션이 없습니다.' : '  찾는 세션이 없습니다.',
      tone: 'empty',
    });
  } else {
    const page = browserPage(height);
    const selected = Math.min(state.selected, items.length - 1);
    const size = Math.min(page, items.length);
    const offset = Math.min(Math.max(0, selected - size + 1), items.length - size);
    for (const [i, s] of items.slice(offset, offset + size).entries()) {
      const index = offset + i;
      const isSelected = index === selected;
      const mark = `${isSelected ? '› ' : '  '}${s.sameWorkspace ? '★' : ' '}`;
      const current = s.id === currentId ? ' (지금 대화)' : '';
      const head = `${mark} ${padToWidth(formatTime(s.updatedAt), 11)} 메시지 ${String(s.messageCount).padStart(3)}개  ${padToWidth(truncateToWidth(s.cwdLabel, 16), 16)}  ${s.title}${current}`;
      const last = s.preview && s.preview !== s.title ? ` · 마지막 질문: ${s.preview}` : '';
      rows.push(
        { text: truncateToWidth(head, width), tone: isSelected ? 'selected' : 'item', index },
        { text: truncateToWidth(`      ${s.id.slice(0, 8)}${last}`, width), tone: 'detail', index },
      );
    }
  }
  while (rows.length < height) rows.push({ text: '', tone: 'empty' });
  return rows.slice(0, Math.max(0, height));
}
