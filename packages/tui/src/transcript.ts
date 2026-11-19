// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import type { BannerRow } from './banner.js';
import { wrapLikeInk } from './cursor.js';
import { renderMarkdown } from './markdown.js';
import { diffRows } from './diff-view.js';
import { padToWidth, textWidth } from './width.js';

/**
 * The conversation as terminal rows. In full-screen mode the app draws the
 * history itself (the terminal's own scrollback is not used), so every
 * message is pre-wrapped here and the viewport shows a window of rows.
 */

export type LineKind =
  'banner' | 'user' | 'assistant' | 'tool' | 'diff' | 'error' | 'info' | 'table';

/** One row of a table line (e.g. /status): a highlighted label and its value. */
export interface TableRow {
  label: string;
  /** May span several lines ("\n"); long lines wrap inside the value column. */
  value: string;
}

export interface Line {
  id: number;
  kind: LineKind;
  text: string;
  /**
   * Tool lines: result preview shown when tool details are expanded (Ctrl+O).
   * Diff lines: the diff rows ("+added", "-removed", ...), joined with newlines.
   */
  detail?: string;
  /** Table lines: the rows under the title (`text`). */
  rows?: readonly TableRow[];
  /** Tool lines: result rows shown even while details are collapsed (run_command output). */
  peek?: number;
}

export type RowTone =
  | 'user'
  | 'assistant'
  | 'tool'
  | 'detail'
  | 'added'
  | 'removed'
  | 'hunk'
  | 'error'
  | 'info'
  | 'banner'
  | 'blank'
  | 'busy'
  | 'tableTitle'
  | 'tableRow'
  | 'tableRule';

export interface DisplayRow {
  key: string;
  /** Prefix column (e.g. "❯ ", "✦ " or indentation). */
  gutter: string;
  text: string;
  tone: RowTone;
  /** For banner rows: the art part, drawn in its own color. */
  art?: string;
  /** For table rows: the label column, already padded to its width ("" on continuation rows). */
  label?: string;
  bannerTone?: BannerRow['tone'];
  /** A running tool line: its gear is drawn bright or dim (blinks). */
  pulse?: 'bright' | 'dim';
  /** Index of the source line in the transcript. */
  line: number;
  /** True for the first row of a user message (used for the sticky prompt). */
  userStart: boolean;
}

/** Width of the gutter that holds a message's prefix symbol; text hangs after it. */
export const GUTTER = 2;
// U+276F is a heavy, neutral-width angle that stays visible on the gray input band.
export const USER_PREFIX = '❯ ';
// U+2726 is a neutral-width symbol, unlike bullets such as U+25CF that render 2 columns wide in CJK locales.
export const ASSISTANT_PREFIX = '✦ ';

/**
 * Word-wraps each source line. A wrap moves the separating space to the start
 * of the next row; that one space is dropped so continuation rows align.
 * Indentation of the source lines themselves (e.g. code) is kept.
 */
function wrap(text: string, width: number): string[] {
  return text.split('\n').flatMap((source) =>
    wrapLikeInk(source, Math.max(1, width))
      .split('\n')
      .map((row, i) => (i > 0 && row.startsWith(' ') ? row.slice(1) : row)),
  );
}

/** Widest label column of a table; longer labels wrap into the value. */
const TABLE_LABEL_MAX = 18;
/** Between the label and the value column. */
const TABLE_DIVIDER = ' │ ';

/**
 * Rows of a table line: the title, then each row separated by a thin rule.
 * Labels share one column; a value wraps inside its own column.
 */
function tableRows(
  line: Line,
  columns: number,
  key: (n: number | string) => string,
  index: number,
): DisplayRow[] {
  const base = { line: index, userStart: false, gutter: ' '.repeat(GUTTER) };
  const rows = line.rows ?? [];
  const labelWidth = Math.min(
    TABLE_LABEL_MAX,
    rows.reduce((w, r) => Math.max(w, textWidth(r.label)), 0),
  );
  const width = Math.max(10, columns - GUTTER);
  const valueWidth = Math.max(4, width - labelWidth - TABLE_DIVIDER.length);
  const rule = (joint: string, n: number): DisplayRow => ({
    ...base,
    key: key(`r${n}`),
    text: `${'─'.repeat(labelWidth + 1)}${joint}${'─'.repeat(Math.max(0, width - labelWidth - 2))}`,
    tone: 'tableRule',
  });
  const out: DisplayRow[] = [{ ...base, key: key('t'), text: line.text, tone: 'tableTitle' }];
  rows.forEach((row, n) => {
    out.push(rule(n === 0 ? '┬' : '┼', n));
    const values = wrap(row.value === '' ? ' ' : row.value, valueWidth);
    values.forEach((text, i) => {
      out.push({
        ...base,
        key: key(`${n}.${i}`),
        label: padToWidth(i === 0 ? row.label : '', labelWidth),
        text,
        tone: 'tableRow',
      });
    });
  });
  return out;
}

/** Indentation of expanded tool details. */
const DETAIL_INDENT = 4;
/** Diff rows shown under a file change while tool details are collapsed. */
export const DIFF_COLLAPSED_ROWS = 12;

export interface RowOptions {
  /** Show tool result previews under tool lines (Ctrl+O). */
  expanded?: boolean;
  /** Render assistant messages as Markdown (`ui.markdown`, /markdown toggles it). */
  markdown?: boolean;
}

/** Rows for one transcript line. User and assistant messages get a blank row above. */
export function lineRows(
  line: Line,
  index: number,
  columns: number,
  banner: BannerRow[],
  options: RowOptions = {},
): DisplayRow[] {
  const { expanded = false, markdown = false } = options;
  const base = { line: index, userStart: false };
  const key = (n: number | string): string => `${line.id}:${n}`;
  switch (line.kind) {
    case 'banner':
      return banner.map((b, n) => ({
        ...base,
        key: key(n),
        gutter: '',
        text: b.text,
        art: b.art,
        bannerTone: b.tone,
        tone: 'banner',
      }));
    case 'user':
    case 'assistant': {
      const prefix = line.kind === 'user' ? USER_PREFIX : ASSISTANT_PREFIX;
      const width = columns - GUTTER;
      const rows =
        line.kind === 'assistant' && markdown
          ? renderMarkdown(line.text, width)
          : wrap(line.text, width);
      const body = rows.map((text, n) => ({
        ...base,
        key: key(n + 1),
        gutter: n === 0 ? prefix : ' '.repeat(GUTTER),
        text,
        tone: line.kind === 'user' ? ('user' as const) : ('assistant' as const),
        userStart: line.kind === 'user' && n === 0,
      }));
      return [{ ...base, key: key(0), gutter: '', text: '', tone: 'blank' }, ...body];
    }
    case 'tool': {
      // A few rows of the result stay visible (a command's output), the rest folds.
      if (!expanded && line.detail && line.peek) {
        const head = wrap(line.text, columns - GUTTER).map((text, n) => ({
          ...base,
          key: key(n),
          gutter: ' '.repeat(GUTTER),
          text,
          tone: 'tool' as const,
        }));
        const all = wrap(line.detail, columns - DETAIL_INDENT);
        const shown: DisplayRow[] = all.slice(0, line.peek).map((text, n) => ({
          ...base,
          key: key(`d${n}`),
          gutter: ' '.repeat(DETAIL_INDENT),
          text,
          tone: 'detail' as const,
        }));
        if (all.length > line.peek) {
          shown.push({
            ...base,
            key: key('more'),
            gutter: ' '.repeat(DETAIL_INDENT),
            text: `… ${all.length - line.peek}줄 더 · Ctrl+O로 전체 보기`,
            tone: 'detail',
          });
        }
        return [...head, ...shown];
      }
      // A collapsed result says how to see it.
      const hint =
        line.detail && !expanded ? ` · 결과 ${line.detail.split('\n').length}줄 Ctrl+O로 보기` : '';
      const head = wrap(line.text + hint, columns - GUTTER).map((text, n) => ({
        ...base,
        key: key(n),
        gutter: ' '.repeat(GUTTER),
        text,
        tone: 'tool' as const,
      }));
      if (!expanded || !line.detail) return head;
      const detail = wrap(line.detail, columns - DETAIL_INDENT).map((text, n) => ({
        ...base,
        key: key(`d${n}`),
        gutter: ' '.repeat(DETAIL_INDENT),
        text,
        tone: 'detail' as const,
      }));
      return [...head, ...detail];
    }
    case 'diff': {
      const head = wrap(line.text, columns - GUTTER).map((text, n) => ({
        ...base,
        key: key(n),
        gutter: ' '.repeat(GUTTER),
        text,
        tone: 'tool' as const,
      }));
      const all = diffRows((line.detail ?? '').split('\n'), columns - DETAIL_INDENT - 1);
      const shown = expanded ? all : all.slice(0, DIFF_COLLAPSED_ROWS);
      const body: DisplayRow[] = shown.map((row, n) => ({
        ...base,
        key: key(`d${n}`),
        gutter: ' '.repeat(DETAIL_INDENT),
        text: row.text,
        tone: row.tone === 'context' ? 'detail' : row.tone,
      }));
      if (shown.length < all.length) {
        body.push({
          ...base,
          key: key('more'),
          gutter: ' '.repeat(DETAIL_INDENT),
          text: `… ${all.length - shown.length}줄 더 · Ctrl+O로 전체 보기`,
          tone: 'detail',
        });
      }
      return [...head, ...body];
    }
    case 'error':
      return wrap(line.text, columns - GUTTER).map((text, n) => ({
        ...base,
        key: key(n),
        gutter: ' '.repeat(GUTTER),
        text,
        tone: 'error' as const,
      }));
    case 'table':
      return tableRows(line, columns, key, index);
    case 'info':
      // Indented like message text, so notices line up under the prefix symbols.
      return wrap(line.text, columns - GUTTER).map((text, n) => ({
        ...base,
        key: key(n),
        gutter: ' '.repeat(GUTTER),
        text,
        tone: 'info',
      }));
  }
}

/**
 * Builds all rows, reusing rows of unchanged lines (keyed by line id and
 * width) so long conversations do not re-wrap on every keystroke.
 */
export class TranscriptRows {
  private cache = new Map<
    number,
    {
      columns: number;
      text: string;
      detail: string | undefined;
      options: string;
      rows: DisplayRow[];
    }
  >();

  build(
    lines: readonly Line[],
    columns: number,
    banner: BannerRow[],
    options: RowOptions = {},
  ): DisplayRow[] {
    const optionKey = `${options.expanded === true}:${options.markdown === true}`;
    const out: DisplayRow[] = [];
    const seen = new Set<number>();
    lines.forEach((line, index) => {
      seen.add(line.id);
      const cached = this.cache.get(line.id);
      let rows: DisplayRow[];
      if (
        cached &&
        cached.columns === columns &&
        cached.text === line.text &&
        cached.detail === line.detail &&
        cached.options === optionKey &&
        line.kind !== 'banner'
      ) {
        rows = cached.rows;
      } else {
        rows = lineRows(line, index, columns, banner, options);
        this.cache.set(line.id, {
          columns,
          text: line.text,
          detail: line.detail,
          options: optionKey,
          rows,
        });
      }
      for (const r of rows) out.push(r.line === index ? r : { ...r, line: index });
    });
    for (const id of [...this.cache.keys()]) if (!seen.has(id)) this.cache.delete(id);
    return out;
  }
}

export interface Viewport {
  /** Index of the first visible row. */
  top: number;
  /** Visible rows (at most `height`). */
  rows: DisplayRow[];
  /** Rows hidden below the viewport (0 when following the end). */
  below: number;
}

/**
 * Window of `height` rows. `follow` shows the end (new output scrolls into
 * view); otherwise `top` is kept, so reading older output is not disturbed
 * by new rows arriving below.
 */
export function viewport(
  all: readonly DisplayRow[],
  height: number,
  follow: boolean,
  top: number,
): Viewport {
  const h = Math.max(1, height);
  const maxTop = Math.max(0, all.length - h);
  const start = follow ? maxTop : Math.min(Math.max(0, top), maxTop);
  const rows = all.slice(start, start + h);
  return { top: start, rows, below: Math.max(0, all.length - (start + rows.length)) };
}

/**
 * The prompt that the top of the viewport belongs to, when that prompt itself
 * has scrolled out of view: the last user message starting above `top`.
 */
export function stickyPrompt(
  all: readonly DisplayRow[],
  lines: readonly Line[],
  top: number,
): Line | null {
  // The prompt is still visible when the first visible row is where it starts.
  if (all[top]?.userStart) return null;
  if (all[top]?.tone === 'blank' && all[top + 1]?.userStart) return null;
  for (let i = Math.min(top, all.length) - 1; i >= 0; i--) {
    const row = all[i] as DisplayRow;
    if (row.userStart) return lines[row.line] ?? null;
  }
  return null;
}
