// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { execFile } from 'node:child_process';

/**
 * Runs an installer script and waits for it (the update install, ADR 0015).
 * Arguments go as a list, never through a shell. A process left running in
 * the background is not an option: terminals (Windows Terminal, IDEs) end a
 * tab's whole process tree when it closes.
 */
export type RunInstaller = (
  file: string,
  args: readonly string[],
  timeoutMs: number,
) => Promise<{ code: number | null; output: string }>;

export const runInstaller: RunInstaller = (file, args, timeoutMs) =>
  new Promise((resolve) => {
    execFile(
      file,
      [...args],
      { timeout: timeoutMs, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
      (error, stdout, stderr) => {
        const code = error ? (typeof error.code === 'number' ? error.code : null) : 0;
        resolve({ code, output: `${String(stdout)}${String(stderr)}` });
      },
    );
  });
