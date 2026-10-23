// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { textRows, wrappedRows } from './cursor.js';

/**
 * Layout of Ink's live (re-rendered) region, kept pinned to the bottom of the
 * terminal:
 *
 *   [pad]        blank rows that push the input to the bottom
 *   [stream]     tail of the answer being streamed
 *   [fixed]      busy line, separator, slash popup, editor, status line
 *
 * Ink writes the live region followed by a newline and, if the region ever
 * reaches the terminal height, clears the whole screen and reprints all past
 * output on every update. So the region is always kept below `rows - 1`.
 */

export interface LiveLayoutInput {
  rows: number;
  columns: number;
  /** Height the live region had after the previous render. */
  reserved: number;
  /** Rows of new scrollback (Static) output printed above the region in this render. */
  newStaticRows: number;
  /** Rows of everything except pad and stream. */
  fixedRows: number;
  /** Text currently being streamed ('' if none). */
  streaming: string;
  /** Width available to the streamed text (less than `columns` with a hanging indent). */
  streamColumns?: number;
  /** Extra rows drawn with the stream, such as the blank line above a message. */
  streamOverheadRows?: number;
}

export interface LiveLayout {
  pad: number;
  /** Tail of `streaming` that fits. */
  streamText: string;
  streamRows: number;
  /** Total live-region height; becomes the next `reserved`. */
  height: number;
}

/** Largest live-region height that never triggers Ink's full-screen redraw. */
export function maxLiveHeight(rows: number): number {
  return Math.max(1, rows - 1);
}

/** The last rows of `text` that fit in `maxRows` rows at `columns`. */
export function tailToRows(
  text: string,
  columns: number,
  maxRows: number,
): { text: string; rows: number } {
  if (maxRows <= 0 || text === '') return { text: '', rows: 0 };
  const lines = text.split('\n');
  const kept: string[] = [];
  let rows = 0;
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i] as string;
    const r = wrappedRows(line, columns);
    if (rows + r > maxRows) {
      if (kept.length === 0) {
        // A single huge line: keep its last characters.
        const chars = Array.from(line);
        kept.unshift(chars.slice(-Math.max(1, maxRows * columns - 1)).join(''));
        rows = maxRows;
      }
      break;
    }
    kept.unshift(line);
    rows += r;
  }
  return { text: kept.join('\n'), rows };
}

export function computeLiveLayout(input: LiveLayoutInput): LiveLayout {
  const max = maxLiveHeight(input.rows);
  const overhead = input.streaming === '' ? 0 : (input.streamOverheadRows ?? 0);
  const stream = tailToRows(
    input.streaming,
    input.streamColumns ?? input.columns,
    max - input.fixedRows - overhead,
  );
  const streamRows = stream.rows === 0 ? 0 : stream.rows + overhead;
  const content = input.fixedRows + streamRows;
  // New scrollback output takes over the space the region had reserved above it.
  const floor = Math.max(0, input.reserved - input.newStaticRows);
  const height = Math.min(max, Math.max(content, floor));
  return {
    pad: Math.max(0, height - content),
    streamText: stream.text,
    streamRows,
    height,
  };
}

/** Rows a scrollback entry occupies (user lines carry the 2-column prompt). */
export function scrollbackRows(text: string, columns: number, prefixWidth = 0): number {
  return textRows(' '.repeat(prefixWidth) + text, columns);
}
