// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { execFile, spawn } from 'node:child_process';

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

/**
 * Starts the updated Blackbear in this terminal and waits for it (an update
 * installed at start, ADR 0039): same program path, same arguments, the
 * terminal handed over as it is. Resolves with its exit code.
 */
export function relaunch(
  file: string,
  args: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
): Promise<number> {
  return new Promise((resolve) => {
    const child = spawn(file, [...args], { stdio: 'inherit', env, windowsHide: false });
    // Ctrl+C belongs to the new Blackbear now; this one only waits.
    const ignore = (): void => undefined;
    process.on('SIGINT', ignore);
    const done = (code: number): void => {
      process.off('SIGINT', ignore);
      resolve(code);
    };
    child.on('error', () => done(1));
    child.on('exit', (code) => done(code ?? 1));
  });
}
