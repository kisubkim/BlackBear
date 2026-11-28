// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { posix, win32 } from 'node:path';

/** How to start the installed Blackbear without a shell. */
export interface Launch {
  command: string;
  args: string[];
}

export interface LocateInput {
  /** `blackbear.path` setting (machine scope); empty means "search PATH". */
  configured: string;
  pathEnv: string;
  platform: NodeJS.Platform;
  exists: (path: string) => boolean;
  /**
   * Launchers tried after PATH: the per-user install folder, which a VS Code
   * started before the install does not have on its PATH yet.
   */
  fallbacks?: readonly string[];
}

export type Located = { ok: true; launch: Launch; from: string } | { ok: false; message: string };

/**
 * Finds the installed Blackbear. On Windows the launcher is a .cmd file,
 * which Node can only run through a shell; to keep arguments out of a shell
 * the extension starts the Node.js runtime shipped next to it instead
 * (`node\node.exe blackbear.mjs`, the same thing the launcher does).
 * Relative PATH entries are skipped so a workspace folder can never supply
 * the executable.
 */
export function locateBlackbear(input: LocateInput): Located {
  const windows = input.platform === 'win32';
  const path = windows ? win32 : posix;
  const names = windows ? ['blackbear.cmd'] : ['blackbear'];
  let file: string | undefined;
  if (input.configured.trim() !== '') {
    file = input.configured.trim();
    if (!path.isAbsolute(file) || !input.exists(file)) {
      return { ok: false, message: `blackbear.path 설정의 파일을 찾을 수 없습니다: ${file}` };
    }
  } else {
    for (const dir of input.pathEnv.split(windows ? ';' : ':')) {
      const clean = dir.trim().replace(/^"(.*)"$/, '$1');
      if (clean === '' || !path.isAbsolute(clean)) continue;
      const found = names.map((n) => path.join(clean, n)).find((p) => input.exists(p));
      if (found) {
        file = found;
        break;
      }
    }
    file ??= input.fallbacks?.find((p) => path.isAbsolute(p) && input.exists(p));
    if (!file) {
      return {
        ok: false,
        message:
          '흑곰을 찾을 수 없습니다. 흑곰을 설치하거나 설정 blackbear.path에 실행 파일 경로를 지정하세요.',
      };
    }
  }
  if (!windows) return { ok: true, launch: { command: file, args: [] }, from: file };
  const dir = path.dirname(file);
  const node = path.join(dir, 'node', 'node.exe');
  const bundle = path.join(dir, 'blackbear.mjs');
  if (!input.exists(node) || !input.exists(bundle)) {
    return {
      ok: false,
      message: `흑곰 설치 폴더에 node\\node.exe 또는 blackbear.mjs가 없습니다: ${dir}`,
    };
  }
  return { ok: true, launch: { command: node, args: [bundle] }, from: file };
}

/** Arguments for `serve --stdio`, from the extension settings. */
export function serveArgs(launch: Launch, configFile: string): string[] {
  const args = [...launch.args, 'serve', '--stdio'];
  if (configFile.trim() !== '') args.push('-c', configFile.trim());
  return args;
}
