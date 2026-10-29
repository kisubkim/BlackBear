// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { execFile } from 'node:child_process';

/**
 * Opens a local file with the system's default program (/diagram opens an
 * HTML page in the browser). Only a path Blackbear wrote itself is passed in;
 * it goes as one argument, never through a shell.
 */
type Env = Readonly<Record<string, string | undefined>>;

function run(command: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(command, args, { timeout: 10_000, windowsHide: true }, (error, stdout) => {
      const missing = (error as NodeJS.ErrnoException | null)?.code === 'ENOENT';
      if (missing) reject(new Error(`${command} 명령이 없습니다`));
      // explorer.exe reports exit code 1 even when it opened the file.
      else if (error && command !== 'explorer.exe') reject(new Error(`${command} 실행 실패`));
      else resolve(String(stdout).trim());
    });
  });
}

export async function openWithDefaultApp(
  path: string,
  platform: NodeJS.Platform = process.platform,
  env: Env = process.env,
): Promise<void> {
  if (platform === 'win32') {
    await run('explorer.exe', [path]);
    return;
  }
  if (platform === 'darwin') {
    await run('open', [path]);
    return;
  }
  if (env['WSL_DISTRO_NAME']) {
    // The Windows browser opens a Windows path of the file.
    const windowsPath = await run('wslpath', ['-w', path]);
    await run('explorer.exe', [windowsPath]);
    return;
  }
  await run('xdg-open', [path]);
}
