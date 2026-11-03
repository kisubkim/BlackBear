// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

/**
 * `npm run mirror -- <URL> [folder]`: fills a company mirror folder from
 * dist/release (run `npm run package` or `package:msi` first). The folder is
 * copied as is to the web server that answers at <URL>.
 *
 *   <folder>/Blackbear-<version>-*.{msi,zip,tar.gz}   release files (older versions are kept)
 *   <folder>/SHA256SUMS.txt                           checksums of every version in the folder
 *   <folder>/latest.txt                               this version (what the one-line install picks)
 *   <folder>/get.ps1, get.sh                          one-line installers that point at <URL>
 *
 * Users then install with `irm <URL>/get.ps1 | iex` or `curl -fsSL <URL>/get.sh | sh`.
 */

import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { URL, fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** The mirror URL, checked: http(s) and nothing a shell would read specially. */
export function mirrorUrl(text) {
  let url;
  try {
    url = new URL(text);
  } catch {
    throw new Error(`주소 형식이 아닙니다: ${text}`);
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error('http:// 또는 https:// 주소여야 합니다');
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new Error('주소에 계정·쿼리·# 부분을 넣을 수 없습니다');
  }
  const value = url.href.replace(/\/+$/, '');
  // Embedded between single quotes in PowerShell and sh.
  if (/['"`$\\\s;]/.test(value)) throw new Error('주소에 쓸 수 없는 문자가 있습니다');
  return value;
}

/** The installer with the mirror line set; the placeholder must appear exactly once. */
export function pointAtMirror(source, placeholder, line) {
  const count = source.split(placeholder).length - 1;
  if (count !== 1) throw new Error(`설치 스크립트에서 "${placeholder}" 줄을 찾지 못했습니다`);
  return source.replace(placeholder, () => line);
}

/** SHA256SUMS lines: the new ones replace the same file names, the rest are kept. */
export function mergeSums(existing, added) {
  const byName = new Map();
  for (const line of `${existing}\n${added}`.split('\n')) {
    const match = /^([0-9a-f]{64}) {2}(\S+)$/.exec(line.trim());
    if (match) byName.set(match[2], line.trim());
  }
  return `${[...byName.values()].join('\n')}\n`;
}

/** Fills `folderArg` (default dist/mirror) for the mirror at `urlArg`. */
export function buildMirror(urlArg, folderArg) {
  const url = mirrorUrl(urlArg);
  const version = JSON.parse(
    readFileSync(join(root, 'packages', 'cli', 'package.json'), 'utf8'),
  ).version;
  const release = join(root, 'dist', 'release');
  const folder = resolve(folderArg ?? join(root, 'dist', 'mirror'));
  const files = [
    `Blackbear-${version}-win-x64.zip`,
    `Blackbear-${version}-linux-x64.tar.gz`,
    `Blackbear-${version}-x64.msi`,
    // VS Code extension (ADR 0018): copied when built, installed separately.
    `Blackbear-vscode-${version}.vsix`,
  ].filter((f, i) => i < 2 || existsSync(join(release, f)));
  for (const f of files) {
    if (!existsSync(join(release, f))) throw new Error(`${f} 이 없습니다. 먼저 npm run package`);
  }
  mkdirSync(folder, { recursive: true });
  for (const f of files) copyFileSync(join(release, f), join(folder, f));

  const sumsPath = join(folder, 'SHA256SUMS.txt');
  const added = readFileSync(join(release, 'SHA256SUMS.txt'), 'utf8');
  writeFileSync(
    sumsPath,
    mergeSums(existsSync(sumsPath) ? readFileSync(sumsPath, 'utf8') : '', added),
  );
  writeFileSync(join(folder, 'latest.txt'), `${version}\n`);

  const ps1 = readFileSync(join(root, 'install', 'get.ps1'), 'utf8');
  writeFileSync(join(folder, 'get.ps1'), pointAtMirror(ps1, "$mirror = ''", `$mirror = '${url}'`));
  const sh = readFileSync(join(root, 'install', 'get.sh'), 'utf8');
  writeFileSync(join(folder, 'get.sh'), pointAtMirror(sh, "MIRROR=''", `MIRROR='${url}'`));
  return { url, folder, version };
}

function main(args) {
  const [urlArg, folderArg] = args;
  if (!urlArg) {
    process.stderr.write('사용법: npm run mirror -- <미러 주소> [폴더, 기본 dist/mirror]\n');
    return 2;
  }
  const { url, folder, version } = buildMirror(urlArg, folderArg);
  process.stdout.write(
    [
      `미러 폴더: ${folder} (버전 ${version}, latest.txt 갱신)`,
      `이 폴더를 ${url}/ 로 열리는 웹 서버에 그대로 올리세요.`,
      '사용자 설치:',
      `  Windows: irm ${url}/get.ps1 | iex`,
      `  Linux:   curl -fsSL ${url}/get.sh | sh`,
      '',
    ].join('\n'),
  );
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
