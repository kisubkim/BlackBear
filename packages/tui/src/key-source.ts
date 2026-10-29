// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { KeyParser } from './keys.js';
import type { Key } from './keys.js';

export type KeyHandler = (keys: Key[]) => void;

/** Where key events come from: the real terminal, or a test driver. */
export interface KeySource {
  subscribe(handler: KeyHandler): () => void;
}

class HandlerSet {
  private readonly handlers = new Set<KeyHandler>();
  add(handler: KeyHandler): () => void {
    this.handlers.add(handler);
    return () => {
      this.handlers.delete(handler);
    };
  }
  dispatch(keys: Key[]): void {
    if (keys.length === 0) return;
    for (const h of [...this.handlers]) h(keys);
  }
}

const BRACKETED_PASTE_ON = '\x1b[?2004h';
const BRACKETED_PASTE_OFF = '\x1b[?2004l';
// Button presses and wheel (1000), motion while a button is held (1002, for selecting
// text), reported in SGR encoding (1006), which has no coordinate limit.
const MOUSE_ON = '\x1b[?1000h\x1b[?1002h\x1b[?1006h';
const MOUSE_OFF = '\x1b[?1002l\x1b[?1000l\x1b[?1006l';

export interface TerminalKeySourceOptions {
  /** Report mouse clicks, drags and wheel. Native text selection then needs Shift+drag. */
  mouse?: boolean;
}

export interface TerminalKeySource extends KeySource {
  /** Restores the terminal (raw mode off, bracketed paste off). Safe to call twice. */
  dispose(): void;
}

/**
 * Reads raw keys from a TTY. Ink is given a dummy stdin, so this is the only
 * reader of the terminal: no key is interpreted twice.
 */
export function createTerminalKeySource(
  stdin: NodeJS.ReadStream,
  stdout: NodeJS.WriteStream,
  options: TerminalKeySourceOptions = {},
): TerminalKeySource {
  const parser = new KeyParser();
  const handlers = new HandlerSet();
  const onData = (data: string | Buffer): void => {
    handlers.dispatch(parser.feed(typeof data === 'string' ? data : data.toString('utf8')));
  };
  stdin.setRawMode(true);
  stdin.setEncoding('utf8');
  stdin.on('data', onData);
  stdin.resume();
  stdout.write(BRACKETED_PASTE_ON + (options.mouse ? MOUSE_ON : ''));

  let disposed = false;
  return {
    subscribe: (handler) => handlers.add(handler),
    dispose: () => {
      if (disposed) return;
      disposed = true;
      stdout.write(BRACKETED_PASTE_OFF + (options.mouse ? MOUSE_OFF : ''));
      stdin.off('data', onData);
      stdin.setRawMode(false);
      stdin.pause();
    },
  };
}

/** Test driver: `send` feeds raw terminal bytes through the real parser. */
export class ManualKeySource implements KeySource {
  private readonly parser = new KeyParser();
  private readonly handlers = new HandlerSet();

  subscribe(handler: KeyHandler): () => void {
    return this.handlers.add(handler);
  }

  send(data: string): void {
    this.handlers.dispatch(this.parser.feed(data));
  }
}
