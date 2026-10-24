// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

const ESC = String.fromCharCode(27);
const BEL = String.fromCharCode(7);

/** Where the app puts the terminal (tab) title. */
export interface TitlePort {
  set(title: string): void;
}

/** Spinner shown in the title while Blackbear works (braille dots turning). */
export const TITLE_SPINNER = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'] as const;
export const TITLE_IDLE_MARK = '✧';
export const TITLE_APPROVAL_MARK = '⏸';

/** Sets the title with OSC 0; repeated titles are not written again. */
export class TerminalTitle implements TitlePort {
  private last: string | null = null;

  constructor(private readonly write: (data: string) => void) {}

  set(title: string): void {
    // Control characters would end the escape sequence early.
    const clean = Array.from(title)
      .filter((ch) => (ch.codePointAt(0) ?? 0) >= 0x20 && ch !== String.fromCharCode(0x7f))
      .join('');
    if (clean === this.last) return;
    this.last = clean;
    this.write(`${ESC}]0;${clean}${BEL}`);
  }

  /** Gives the title back to the terminal (an empty title restores the tab's own name). */
  reset(): void {
    this.last = null;
    this.write(`${ESC}]0;${BEL}`);
  }
}
