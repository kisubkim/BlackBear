// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

/**
 * `npm run mirror -- <URL> [folder]`: fills a company mirror folder from
 * dist/release (run `npm run package` or `package:msi` first). The folder is
 * copied as is to the web server that answers at <URL>.
 *
 * The work is done by the server kit's make-mirror.mjs (tools/server), which
 * an operator can also run on the server with downloaded release files.
 * See docs/SERVER_OPERATIONS.md.
 */

import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fillMirror, mergeSums, mirrorUrl, pointAtMirror } from '../server/make-mirror.mjs';

export { mergeSums, mirrorUrl, pointAtMirror };

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

/**
 * Fills `folderArg` (default dist/mirror) for the mirror at `urlArg`. With
 * `policyUrl` the installers also install the policy published there.
 */
export function buildMirror(urlArg, folderArg, policyUrl) {
  const version = JSON.parse(
    readFileSync(join(root, 'packages', 'cli', 'package.json'), 'utf8'),
  ).version;
  const { url, folder } = fillMirror({
    release: join(root, 'dist', 'release'),
    version,
    url: urlArg,
    ...(policyUrl ? { policyUrl } : {}),
    folder: resolve(folderArg ?? join(root, 'dist', 'mirror')),
  });
  return { url, folder, version };
}

function main(argv) {
  const at = argv.indexOf('--policy-url');
  const policyUrl = at >= 0 ? argv[at + 1] : undefined;
  const args = at >= 0 ? argv.filter((_, i) => i !== at && i !== at + 1) : argv;
  const [urlArg, folderArg] = args;
  if (!urlArg || (at >= 0 && !policyUrl)) {
    process.stderr.write(
      '사용법: npm run mirror -- <미러 주소> [폴더, 기본 dist/mirror] [--policy-url <정책 서버 폴더 주소>]\n',
    );
    return 2;
  }
  const { url, folder, version } = buildMirror(urlArg, folderArg, policyUrl);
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
