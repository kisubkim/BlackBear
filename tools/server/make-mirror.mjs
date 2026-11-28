#!/usr/bin/env node
// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

/**
 * Fills a company mirror folder from release files (docs/SERVER_OPERATIONS.md).
 * Works from the files of a GitHub release (or dist/release), so the server
 * needs no development checkout:
 *
 *   node make-mirror.mjs --release <folder with the release files> --url <mirror URL>
 *                        --out <mirror folder> [--version X.Y.Z]
 *
 *   <out>/Blackbear-<version>-*.{msi,zip,tar.gz}, Blackbear-vscode-<version>[-<platform>].vsix
 *   <out>/SHA256SUMS.txt     checksums of every version in the folder
 *   <out>/latest.txt         this version (what the one-line install picks)
 *   <out>/get.ps1, get.sh    one-line installers that point at <URL>; with
 *                            --policy-url they also install the signed policy
 *                            published there (publish-policy.mjs)
 *
 * Every file is checked against the release's SHA256SUMS.txt before it is
 * copied. Older versions already in the folder are kept.
 */

import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { URL, fileURLToPath } from 'node:url';
import {
  RELEASE_SIGNING_STATE,
  daysLater,
  findBlackbear,
  readReleaseSigning,
  signReleaseList,
} from './prepare-policy.mjs';

const here = dirname(fileURLToPath(import.meta.url));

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

/** Hashes by file name from a SHA256SUMS text. */
function sumsByName(text) {
  const out = new Map();
  for (const line of text.split('\n')) {
    const match = /^([0-9a-f]{64}) {2}(\S+)$/.exec(line.trim());
    if (match) out.set(match[2], match[1]);
  }
  return out;
}

const compareVersions = (a, b) => {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
  return 0;
};

/** The newest version that has a Windows zip in the release folder. */
export function newestVersion(release) {
  const versions = readdirSync(release)
    .map((f) => /^Blackbear-(\d+\.\d+\.\d+)-win-x64\.zip$/.exec(f)?.[1])
    .filter((v) => v !== undefined);
  if (versions.length === 0) {
    throw new Error(`${release} 에 Blackbear-<버전>-win-x64.zip 이 없습니다`);
  }
  return versions.sort(compareVersions).at(-1);
}

/** get.ps1 and get.sh: next to this script in the server kit, or install/ in the repository. */
export function installerTemplates() {
  for (const dir of [join(here, 'templates'), join(here, '..', '..', 'install')]) {
    if (existsSync(join(dir, 'get.ps1')) && existsSync(join(dir, 'get.sh'))) {
      return {
        ps1: readFileSync(join(dir, 'get.ps1'), 'utf8'),
        sh: readFileSync(join(dir, 'get.sh'), 'utf8'),
      };
    }
  }
  throw new Error('get.ps1·get.sh 템플릿을 찾지 못했습니다(서버 키트의 templates 폴더)');
}

/**
 * Copies one version into the mirror folder after checking every file
 * against the release checksums, merges the checksums and points the
 * installers at `url`. The Windows zip and Linux archive are required; the
 * MSI and the VS Code extension are copied when present.
 */
export function fillMirror({
  release,
  version,
  url: urlArg,
  policyUrl: policyArg,
  folder,
  templates,
}) {
  const url = mirrorUrl(urlArg);
  const policyUrl = policyArg ? mirrorUrl(policyArg) : '';
  const sumsPath = join(release, 'SHA256SUMS.txt');
  if (!existsSync(sumsPath)) throw new Error(`${sumsPath} 가 없습니다`);
  const releaseSums = readFileSync(sumsPath, 'utf8');
  const expected = sumsByName(releaseSums);
  const required = [`Blackbear-${version}-win-x64.zip`, `Blackbear-${version}-linux-x64.tar.gz`];
  const optional = [
    `Blackbear-${version}-x64.msi`,
    // VS Code extensions with the CLI (ADR 0041); the one without it before 0.10.4.
    `Blackbear-vscode-${version}-win32-x64.vsix`,
    `Blackbear-vscode-${version}-linux-x64.vsix`,
    `Blackbear-vscode-${version}.vsix`,
  ];
  for (const f of required) {
    if (!existsSync(join(release, f))) throw new Error(`${f} 이 없습니다`);
  }
  const files = [...required, ...optional.filter((f) => existsSync(join(release, f)))];
  for (const f of files) {
    const want = expected.get(f);
    if (!want) throw new Error(`SHA256SUMS.txt에 ${f} 가 없습니다`);
    const got = createHash('sha256')
      .update(readFileSync(join(release, f)))
      .digest('hex');
    if (got !== want)
      throw new Error(`체크섬이 맞지 않습니다: ${f} (받은 파일이 손상되었거나 바뀜)`);
  }
  mkdirSync(folder, { recursive: true });
  for (const f of files) copyFileSync(join(release, f), join(folder, f));
  const lines = files.map((f) => `${expected.get(f)}  ${f}`).join('\n');
  const mirrorSums = join(folder, 'SHA256SUMS.txt');
  writeFileSync(
    mirrorSums,
    mergeSums(existsSync(mirrorSums) ? readFileSync(mirrorSums, 'utf8') : '', lines),
  );
  writeFileSync(join(folder, 'latest.txt'), `${version}\n`);
  const t = templates ?? installerTemplates();
  const ps1 = pointAtMirror(t.ps1, "$mirror = ''", `$mirror = '${url}'`);
  const sh = pointAtMirror(t.sh, "MIRROR=''", `MIRROR='${url}'`);
  writeFileSync(
    join(folder, 'get.ps1'),
    policyUrl ? pointAtMirror(ps1, "$policyBase = ''", `$policyBase = '${policyUrl}'`) : ps1,
  );
  writeFileSync(
    join(folder, 'get.sh'),
    policyUrl ? pointAtMirror(sh, "POLICY_BASE=''", `POLICY_BASE='${policyUrl}'`) : sh,
  );
  return { url, policyUrl, folder, version, files };
}

function parse(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 2) {
    const key = (argv[i] ?? '').replace(/^--/, '');
    if (
      !['release', 'url', 'policy-url', 'out', 'version'].includes(key) ||
      argv[i + 1] === undefined
    ) {
      throw new Error(`알 수 없는 인자이거나 값이 없습니다: ${argv[i]}`);
    }
    out[key] = argv[i + 1];
  }
  if (!out.release || !out.url || !out.out) {
    throw new Error(
      '사용법: node make-mirror.mjs --release <릴리스 파일 폴더> --url <미러 주소> --out <미러 폴더> [--policy-url <정책 서버 폴더 주소>] [--version X.Y.Z]',
    );
  }
  return out;
}

/** The version a signed release.json lists, or null without one. */
function releaseVersion(file) {
  try {
    const list = JSON.parse(readFileSync(file, 'utf8'));
    return JSON.parse(Buffer.from(list.payload, 'base64url').toString('utf8')).version ?? null;
  } catch {
    return null;
  }
}

/**
 * Signs the release list for automatic updates (ADR 0028) with the key
 * prepare-policy -Publish used on this server; says what to do when there is none.
 */
export function autoSign(folder, { state = RELEASE_SIGNING_STATE, bb, now = new Date() } = {}) {
  const saved = readReleaseSigning(state);
  if (!saved) {
    // No key on this server: the list is signed on the admin PC (prepare-policy).
    const latest = readFileSync(join(folder, 'latest.txt'), 'utf8').trim();
    const listed = releaseVersion(join(folder, 'release.json'));
    if (listed === latest)
      return `자동 업데이트용 릴리스 목록(release.json): 버전 ${latest} 서명됨`;
    return [
      `주의: 자동 업데이트용 릴리스 목록(release.json)이 ${listed ? `예전 버전(${listed})입니다` : '없습니다'}. 그대로면 PC는 ${latest}을 알리기만 하고 자동 설치하지 않습니다.`,
      '  관리 PC(개인 키가 있는 곳)에서 prepare-policy를 다시 실행해 배포 폴더를 publish-policy로 올리세요(release.json이 미러 폴더에 놓임).',
      '  이 서버에 키가 있으면 여기서 prepare-policy -Publish를 한 번 실행하면, 이후 make-mirror가 버전을 넣을 때마다 자동으로 서명합니다.',
    ].join('\n');
  }
  try {
    const expires = daysLater(now, saved.days ?? 180);
    const { kid } = signReleaseList({
      folder,
      keysDir: saved.keys,
      kid: saved.kid,
      expires,
      bb: bb ?? findBlackbear(),
    });
    return (
      '자동 업데이트용 릴리스 목록(release.json)을 서명했습니다: 키 ' + kid + ', 만료 ' + expires
    );
  } catch (error) {
    return (
      '주의: 릴리스 목록을 서명하지 못했습니다(자동 업데이트가 이 버전을 받지 않음): ' +
      (error instanceof Error ? error.message : String(error))
    );
  }
}

function main(argv) {
  const args = parse(argv);
  const release = resolve(args.release);
  const version = args.version ?? newestVersion(release);
  const { url, policyUrl, folder, files } = fillMirror({
    release,
    version,
    url: args.url,
    ...(args['policy-url'] ? { policyUrl: args['policy-url'] } : {}),
    folder: resolve(args.out),
  });
  process.stdout.write(
    [
      `미러 폴더: ${folder} (버전 ${version}, 파일 ${files.length}개 체크섬 확인, latest.txt 갱신)`,
      `이 폴더가 ${url}/ 로 열려야 합니다.`,
      '사용자 설치:',
      `  Windows: irm ${url}/get.ps1 | iex`,
      `  Linux:   curl -fsSL ${url}/get.sh | sh`,
      policyUrl
        ? `한 줄 설치가 ${policyUrl}/ 의 정책(policy.json, policy-signing.json)도 함께 설치합니다(관리자 승인 필요).`
        : '한 줄 설치는 정책을 설치하지 않습니다(--policy-url 을 주면 함께 설치).',
      autoSign(folder),
      '',
    ].join('\n'),
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
