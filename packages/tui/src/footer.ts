// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

const ESC = String.fromCharCode(27);
const SAVE_CURSOR = `${ESC}7`;
const RESTORE_CURSOR = `${ESC}8`;
const ERASE_LINE_END = `${ESC}[K`;
const CLEAR_SCREEN = `${ESC}[2J${ESC}[H`;
/** Ink wraps each update in these (synchronized output, DEC mode 2026). */
const BEGIN_UPDATE = `${ESC}[?2026h`;
const END_UPDATE = `${ESC}[?2026l`;

/**
 * The last screen row, and where the input cursor belongs.
 *
 * Ink must draw fewer rows than the terminal has (at full height it clears
 * the whole screen on every update and misplaces the cursor), so the app's
 * frame ends one row early and this line is written into the last row
 * directly, after every update Ink writes.
 */
export class FooterLine {
  /** Styled text of the row (already cut to the terminal width). */
  text = '';
  /** 0-based screen position of the input cursor, set by the app on every render. */
  cursor: { x: number; y: number } | null = null;

  set(text: string): void {
    this.text = text;
  }

  setCursor(cursor: { x: number; y: number } | null): void {
    this.cursor = cursor;
  }
}

interface TtyLike {
  write: NodeJS.WriteStream['write'];
  rows: number;
}

export interface ScreenStream<T> {
  /** The stream to give Ink. */
  stream: T;
  /**
   * Clears the screen and writes the last update again. Used after a
   * resize, when the terminal's reflow can leave stale cells behind. (Ink's
   * own `clear()` cannot be used: it records the erased frame as still
   * drawn, so nothing is redrawn until the next change and the screen stays
   * blank.)
   */
  repaint(): void;
}

// Without synchronized-update markers, frames are told from cursor-only moves by size.
const MIN_FRAME_LENGTH = 32;

/**
 * Wraps the terminal stream given to Ink.
 *
 * - Everything Ink writes between the begin/end markers of one update is
 *   kept, so the last update can be replayed onto a cleared screen.
 * - After each update the footer is drawn into the last row (cursor saved
 *   and restored) and the cursor is put on the input at its absolute
 *   position. The latter corrects Ink 6.8: when the previous frame was at
 *   least as tall as the screen (after the window got shorter), Ink clears
 *   the screen and leaves the cursor one row too high, which put the IME
 *   composition on the wrong row.
 */
export function withFooter<T extends TtyLike>(stdout: T, footer: FooterLine): ScreenStream<T> {
  const raw = stdout.write.bind(stdout) as (data: unknown, ...rest: unknown[]) => boolean;
  let lastUpdate = '';
  let pending: string | null = null;

  const finish = (): void => {
    if (stdout.rows > 0) {
      raw(`${SAVE_CURSOR}${ESC}[${stdout.rows};1H${footer.text}${ERASE_LINE_END}${RESTORE_CURSOR}`);
    }
    if (footer.cursor) raw(`${ESC}[${footer.cursor.y + 1};${footer.cursor.x + 1}H`);
  };

  const write = (chunk: unknown, ...rest: unknown[]): boolean => {
    const ok = raw(chunk, ...rest);
    if (typeof chunk !== 'string') return ok;
    if (chunk === BEGIN_UPDATE) {
      pending = '';
    } else if (chunk === END_UPDATE) {
      if (pending !== null && pending !== '') {
        lastUpdate = pending;
        finish();
      }
      pending = null;
    } else if (pending !== null) {
      pending += chunk;
    } else if (chunk.length >= MIN_FRAME_LENGTH) {
      lastUpdate = chunk;
      finish();
    }
    return ok;
  };

  const stream = new Proxy(stdout, {
    get(target, prop) {
      if (prop === 'write') return write;
      // Read from the stream itself so native getters (columns, rows) see their own object.
      const value: unknown = Reflect.get(target, prop);
      return typeof value === 'function'
        ? (value as (...a: unknown[]) => unknown).bind(target)
        : value;
    },
  });
  return {
    stream,
    repaint: () => {
      raw(CLEAR_SCREEN + lastUpdate);
      finish();
    },
  };
}
