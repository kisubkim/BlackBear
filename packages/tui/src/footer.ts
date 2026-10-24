// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

const ESC = String.fromCharCode(27);
const SAVE_CURSOR = `${ESC}7`;
const RESTORE_CURSOR = `${ESC}8`;
const ERASE_LINE_END = `${ESC}[K`;

/**
 * The last screen row. Ink must draw fewer rows than the terminal has (at
 * full height it clears the whole screen on every update and misplaces the
 * cursor), so the app's frame ends one row early and this line is written
 * into the last row directly, after every frame Ink writes.
 */
export class FooterLine {
  /** Styled text of the row (already cut to the terminal width). */
  text = '';

  set(text: string): void {
    this.text = text;
  }
}

interface TtyLike {
  write: NodeJS.WriteStream['write'];
  rows: number;
}

/**
 * Wraps the terminal stream given to Ink: after each frame Ink writes, the
 * footer is drawn into the last row. The cursor is saved and restored around
 * it, so Ink's own relative cursor movements are not affected. Ink erases
 * the row when it redraws, which is why it is written every time.
 */
export function withFooter<T extends TtyLike>(stdout: T, footer: FooterLine): T {
  const write = (chunk: unknown, ...rest: unknown[]): boolean => {
    const ok = (stdout.write as (...args: unknown[]) => boolean)(chunk, ...rest);
    // Ink's synchronized-update markers are short separate writes; frames are not.
    if (typeof chunk === 'string' && chunk.length > 16 && stdout.rows > 0) {
      (stdout.write as (data: string) => boolean)(
        `${SAVE_CURSOR}${ESC}[${stdout.rows};1H${footer.text}${ERASE_LINE_END}${RESTORE_CURSOR}`,
      );
    }
    return ok;
  };
  return new Proxy(stdout, {
    get(target, prop) {
      if (prop === 'write') return write;
      // Read from the stream itself so native getters (columns, rows) see their own object.
      const value: unknown = Reflect.get(target, prop);
      return typeof value === 'function'
        ? (value as (...a: unknown[]) => unknown).bind(target)
        : value;
    },
  });
}
