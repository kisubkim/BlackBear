// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

/**
 * Raw terminal input → key events. Handles the VT sequences sent by xterm-like
 * terminals and by Windows (Windows Terminal / conhost through libuv's VT
 * translation), plus bracketed paste.
 *
 * A newline is Ctrl+J (a line feed: also Ctrl+Enter in Windows Terminal, and
 * Shift+Enter once /terminal-setup has bound it), Alt+Enter, a reported
 * Shift/Ctrl+Enter sequence, or a line ending with a backslash (the editor).
 * Without that setup most terminals send Shift+Enter as a plain Enter.
 */

export type MoveKey =
  'left' | 'right' | 'up' | 'down' | 'home' | 'end' | 'word-left' | 'word-right';

export type MouseAction = 'press' | 'drag' | 'release' | 'wheel-up' | 'wheel-down' | 'other';

export type Key =
  | { type: 'text'; text: string }
  | { type: 'paste'; text: string }
  | { type: 'enter' }
  | { type: 'newline' }
  | { type: 'backspace' }
  | { type: 'delete' }
  | { type: 'delete-word' }
  | { type: 'move'; to: MoveKey }
  | { type: 'tab' }
  | { type: 'shift-tab' }
  | { type: 'escape' }
  /** Alt+V: paste an image from the clipboard. */
  | { type: 'paste-image' }
  /** Ctrl+<letter> that has no dedicated meaning above (a, c, d, e, k, l, o, u, ...). */
  | { type: 'ctrl'; key: string }
  | { type: 'page'; direction: 'up' | 'down' }
  /** Function key F1..F12. */
  | { type: 'function'; n: number }
  /** Mouse event (SGR 1006 encoding); x and y are 1-based screen cells. */
  | { type: 'mouse'; action: MouseAction; x: number; y: number }
  | { type: 'unknown'; sequence: string };

const PASTE_START = '\x1b[200~';
const PASTE_END = '\x1b[201~';

const CSI_KEYS: Record<string, Key> = {
  A: { type: 'move', to: 'up' },
  B: { type: 'move', to: 'down' },
  C: { type: 'move', to: 'right' },
  D: { type: 'move', to: 'left' },
  H: { type: 'move', to: 'home' },
  F: { type: 'move', to: 'end' },
  Z: { type: 'shift-tab' },
};

/** F1..F4 as SS3 (ESC O P..S, xterm and Windows Terminal) or CSI (ESC [ 1 ; mod P..S). */
const FUNCTION_FINALS: Record<string, number> = { P: 1, Q: 2, R: 3, S: 4 };

const TILDE_KEYS: Record<string, Key> = {
  // F1..F12 in the VT220 "ESC [ n ~" form.
  '11': { type: 'function', n: 1 },
  '12': { type: 'function', n: 2 },
  '13': { type: 'function', n: 3 },
  '14': { type: 'function', n: 4 },
  '15': { type: 'function', n: 5 },
  '17': { type: 'function', n: 6 },
  '18': { type: 'function', n: 7 },
  '19': { type: 'function', n: 8 },
  '20': { type: 'function', n: 9 },
  '21': { type: 'function', n: 10 },
  '23': { type: 'function', n: 11 },
  '24': { type: 'function', n: 12 },
  '1': { type: 'move', to: 'home' },
  '7': { type: 'move', to: 'home' },
  '4': { type: 'move', to: 'end' },
  '8': { type: 'move', to: 'end' },
  '3': { type: 'delete' },
  '5': { type: 'page', direction: 'up' },
  '6': { type: 'page', direction: 'down' },
};

/** SGR mouse report: ESC [ < button ; x ; y (M = press/motion, m = release). */
export function mouseKey(button: number, x: number, y: number, final: string): Key {
  let action: MouseAction = 'other';
  if (button === 64) action = 'wheel-up';
  else if (button === 65) action = 'wheel-down';
  else if ((button & 3) === 0 && (button & 32) === 0) action = final === 'M' ? 'press' : 'release';
  // Motion with the left button held (reported with mode 1002).
  else if ((button & 3) === 0 && (button & 32) !== 0 && final === 'M') action = 'drag';
  return { type: 'mouse', action, x, y };
}

function csiKey(params: string, final: string): Key {
  // Enter with Shift or Ctrl where the terminal reports it (kitty "CSI 13;2u",
  // xterm modifyOtherKeys "CSI 27;2;13~"): a line break.
  if (/^13;[25]$/.test(params) && final === 'u') return { type: 'newline' };
  if (/^27;[25];13$/.test(params) && final === '~') return { type: 'newline' };
  if (final === '~') {
    const [code] = params.split(';');
    return TILDE_KEYS[code ?? ''] ?? { type: 'unknown', sequence: `\x1b[${params}${final}` };
  }
  const fn = FUNCTION_FINALS[final];
  if (fn !== undefined) return { type: 'function', n: fn };
  const base = CSI_KEYS[final];
  if (!base) return { type: 'unknown', sequence: `\x1b[${params}${final}` };
  // Modifier parameter: 1;3 = Alt, 1;5 = Ctrl. Ctrl/Alt + left/right move by word.
  const modifier = Number(params.split(';')[1] ?? '1');
  if (base.type === 'move' && (modifier === 3 || modifier === 5)) {
    if (base.to === 'left') return { type: 'move', to: 'word-left' };
    if (base.to === 'right') return { type: 'move', to: 'word-right' };
  }
  return base;
}

function controlKey(code: number): Key {
  switch (code) {
    case 0x0d:
      return { type: 'enter' };
    case 0x0a:
      return { type: 'newline' }; // Ctrl+J
    case 0x09:
      return { type: 'tab' };
    case 0x08:
    case 0x7f:
      return { type: 'backspace' };
    case 0x17:
      return { type: 'delete-word' }; // Ctrl+W
    default:
      if (code >= 0x01 && code <= 0x1a) {
        return { type: 'ctrl', key: String.fromCharCode(code + 0x60) };
      }
      return { type: 'unknown', sequence: String.fromCharCode(code) };
  }
}

/**
 * Stateful parser: escape sequences and bracketed paste may be split across
 * `data` chunks.
 */
export class KeyParser {
  private pending = '';
  private pasting: string | null = null;

  feed(data: string): Key[] {
    let input = this.pending + data;
    this.pending = '';
    const keys: Key[] = [];

    // Without bracketed paste support, a paste arrives as one chunk with line
    // breaks. Treat such chunks as paste so they do not submit line by line.
    if (
      this.pasting === null &&
      !input.includes('\x1b') &&
      input.length > 1 &&
      /[\r\n]/.test(input.slice(0, -1))
    ) {
      return [{ type: 'paste', text: input.replace(/\r\n?/g, '\n') }];
    }

    while (input.length > 0) {
      if (this.pasting !== null) {
        const end = input.indexOf(PASTE_END);
        if (end === -1) {
          // Keep a possible partial end marker for the next chunk.
          const keep = partialSuffix(input, PASTE_END);
          this.pasting += input.slice(0, input.length - keep);
          this.pending = input.slice(input.length - keep);
          return keys;
        }
        this.pasting += input.slice(0, end);
        keys.push({ type: 'paste', text: this.pasting.replace(/\r\n?/g, '\n') });
        this.pasting = null;
        input = input.slice(end + PASTE_END.length);
        continue;
      }

      if (input.startsWith(PASTE_START)) {
        this.pasting = '';
        input = input.slice(PASTE_START.length);
        continue;
      }

      const ch = input[0] as string;
      const code = ch.charCodeAt(0);

      if (ch === '\x1b') {
        if (input.length === 1) {
          keys.push({ type: 'escape' });
          input = '';
          continue;
        }
        const next = input[1] as string;
        if (next === '[' && input[2] === '<') {
          // eslint-disable-next-line no-control-regex -- SGR mouse report
          const mouse = /^\x1b\[<(\d+);(\d+);(\d+)([Mm])/.exec(input);
          if (mouse) {
            keys.push(
              mouseKey(Number(mouse[1]), Number(mouse[2]), Number(mouse[3]), mouse[4] as string),
            );
            input = input.slice(mouse[0].length);
            continue;
          }
          // eslint-disable-next-line no-control-regex -- incomplete mouse report
          if (/^\x1b\[<[\d;]*$/.test(input)) {
            this.pending = input;
            return keys;
          }
        }
        if (next === '[') {
          // CSI: parameters (0x30-0x3f) then a final byte (0x40-0x7e).
          // eslint-disable-next-line no-control-regex -- CSI escape sequence
          const match = /^\x1b\[([0-9;?]*)([\x40-\x7e])/.exec(input);
          if (!match) {
            // eslint-disable-next-line no-control-regex -- incomplete escape sequence
            if (/^\x1b\[[0-9;?]*$/.test(input)) {
              this.pending = input; // incomplete; wait for more data
              return keys;
            }
            keys.push({ type: 'unknown', sequence: input.slice(0, 2) });
            input = input.slice(2);
            continue;
          }
          keys.push(csiKey(match[1] ?? '', match[2] ?? ''));
          input = input.slice(match[0].length);
          continue;
        }
        if (next === 'O' && input.length >= 3) {
          // SS3 (application cursor mode): ESC O A..D, H, F; F1..F4: ESC O P..S
          const fn = FUNCTION_FINALS[input[2] as string];
          keys.push(
            fn !== undefined
              ? { type: 'function', n: fn }
              : (CSI_KEYS[input[2] as string] ?? { type: 'unknown', sequence: input.slice(0, 3) }),
          );
          input = input.slice(3);
          continue;
        }
        if (next === '\r' || next === '\n') {
          keys.push({ type: 'newline' }); // Alt+Enter
          input = input.slice(2);
          continue;
        }
        if (next === 'v' || next === 'V') {
          keys.push({ type: 'paste-image' });
          input = input.slice(2);
          continue;
        }
        if (next === 'b' || next === 'f') {
          keys.push({ type: 'move', to: next === 'b' ? 'word-left' : 'word-right' });
          input = input.slice(2);
          continue;
        }
        if (next === '\x7f' || next === '\x08') {
          keys.push({ type: 'delete-word' }); // Alt+Backspace
          input = input.slice(2);
          continue;
        }
        if (next === '\x1b') {
          keys.push({ type: 'escape' });
          input = input.slice(1);
          continue;
        }
        keys.push({ type: 'unknown', sequence: input.slice(0, 2) });
        input = input.slice(2);
        continue;
      }

      if (code < 0x20 || code === 0x7f) {
        keys.push(controlKey(code));
        input = input.slice(1);
        continue;
      }

      // Printable run (includes IME-composed Hangul, which arrives as committed text).
      // eslint-disable-next-line no-control-regex -- terminal input is made of control bytes
      const run = /^[^\x00-\x1f\x7f]+/.exec(input)?.[0] ?? ch;
      keys.push({ type: 'text', text: run });
      input = input.slice(run.length);
    }
    return keys;
  }
}

/** Length of the longest suffix of `text` that is a prefix of `marker`. */
function partialSuffix(text: string, marker: string): number {
  for (let n = Math.min(marker.length - 1, text.length); n > 0; n--) {
    if (marker.startsWith(text.slice(text.length - n))) return n;
  }
  return 0;
}
