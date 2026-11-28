// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { createInterface } from 'node:readline';
import { serve } from '@blackbear/engine';
import type { Runtime, RuntimeDeps, SessionOptions } from '@blackbear/engine';
import { createSettingsPort } from '../settings-port.js';

/**
 * `blackbear serve --stdio` (ADR 0017): the editor protocol on stdin/stdout.
 * stdout carries protocol messages only; nothing else may be written to it.
 */
export async function serveStdio(
  runtime: Runtime,
  deps: RuntimeDeps,
  sessionOptions: SessionOptions,
  signal: AbortSignal,
  input?: AsyncIterable<string>,
): Promise<number> {
  const lines = input ?? createInterface({ input: process.stdin, crlfDelay: Infinity });
  // SIGINT/SIGTERM end the input, which ends the server after the open turn is cancelled.
  const close = (): void => {
    if ('close' in lines && typeof lines.close === 'function') lines.close();
  };
  signal.addEventListener('abort', close, { once: true });
  try {
    return await serve({
      runtime,
      deps,
      sessionOptions,
      // Servers and models from the editor (ADR 0042), as /server and /model.
      settings: (session) => createSettingsPort(runtime, session, deps.fetch),
      input: lines,
      write: (line) => runtime.io.stdout.write(`${line}\n`),
    });
  } finally {
    signal.removeEventListener('abort', close);
  }
}
