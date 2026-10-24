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

/** Ink's "erase the previous frame" (ansi-escapes eraseLines): erase line + up, ..., erase line, column 1. */
const ERASE_LINES = new RegExp(`(?:${ESC}\\[2K${ESC}\\[1A)*${ESC}\\[2K${ESC}\\[G`);
const HOME = `${ESC}[H`;

/**
 * Ink redraws by erasing every row of the previous frame (bottom up) and
 * then writing the new frame top down. A terminal that paints in between
 * (ConPTY passes the synchronized-update markers on without waiting) shows
 * the lower rows blank for a moment, so the bottom of the screen flickered
 * on every update. Instead the frame is written over the old one from the
 * top-left corner, clearing only what is left at the end of each row, so
 * no row is ever blank in between. Valid because the frame always starts at
 * the top of the (alternate) screen.
 */
export function overwriteInPlace(update: string): string {
  const match = ERASE_LINES.exec(update);
  if (!match) return update;
  const before = update.slice(0, match.index);
  const frame = update.slice(match.index + match[0].length);
  return before + HOME + frame.split('\n').join(`${ERASE_LINE_END}\n`);
}

/**
 * Wraps the terminal stream given to Ink.
 *
 * - Everything Ink writes between the begin/end markers of one update is
 *   collected and sent as a single write, so the terminal never shows a
 *   half-drawn frame, and kept so it can be replayed onto a cleared screen.
 * - Each update ends with the footer drawn into the last row (cursor saved
 *   and restored) and the cursor put on the input at its absolute
 *   position. The latter corrects Ink 6.8: when the previous frame was at
 *   least as tall as the screen (after the window got shorter), Ink clears
 *   the screen and leaves the cursor one row too high, which put the IME
 *   composition on the wrong row.
 */
export function withFooter<T extends TtyLike>(stdout: T, footer: FooterLine): ScreenStream<T> {
  const raw = stdout.write.bind(stdout) as (data: unknown, ...rest: unknown[]) => boolean;
  let lastUpdate = '';
  let pending: string | null = null;

  /** Footer row and input cursor, appended to every update. */
  const tail = (): string => {
    let out = '';
    if (stdout.rows > 0) {
      out += `${SAVE_CURSOR}${ESC}[${stdout.rows};1H${footer.text}${ERASE_LINE_END}${RESTORE_CURSOR}`;
    }
    if (footer.cursor) out += `${ESC}[${footer.cursor.y + 1};${footer.cursor.x + 1}H`;
    return out;
  };

  const write = (chunk: unknown, ...rest: unknown[]): boolean => {
    if (typeof chunk !== 'string') return raw(chunk, ...rest);
    if (chunk === BEGIN_UPDATE) {
      pending = '';
      return true;
    }
    if (pending !== null) {
      if (chunk !== END_UPDATE) {
        pending += chunk;
        return true;
      }
      // The whole update, the footer and the cursor go out as one write, and the
      // frame overwrites the old one in place: Ink's erase-everything-first redraw
      // and a footer drawn separately afterwards made the bottom rows flicker on
      // every update (animations, streaming).
      const update = overwriteInPlace(pending);
      pending = null;
      if (update !== '') lastUpdate = update;
      return raw(`${BEGIN_UPDATE}${update}${update === '' ? '' : tail()}${END_UPDATE}`, ...rest);
    }
    if (chunk.length >= MIN_FRAME_LENGTH) {
      lastUpdate = overwriteInPlace(chunk);
      return raw(lastUpdate + tail(), ...rest);
    }
    return raw(chunk, ...rest);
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
      raw(`${BEGIN_UPDATE}${CLEAR_SCREEN}${lastUpdate}${tail()}${END_UPDATE}`);
    },
  };
}
