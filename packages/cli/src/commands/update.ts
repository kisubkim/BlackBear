// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { RELEASE_FILE, isVersion, signReleaseList, userHomeDir } from '@blackbear/policy';
import { ExitCode } from '../io.js';
import type { Io } from '@blackbear/engine';
import { cliVersion } from '../io.js';
import type { Runtime } from '@blackbear/engine';
import {
  checkForUpdate,
  downloadUpdate,
  installKind,
  installLogPath,
  knownUpdate,
  readUpdateState,
  parseSums,
  applyUpdate,
  selfUpdating,
} from '../update.js';
import type { UpdateCheck, UpdateContext } from '../update.js';
import type { RunInstaller } from '@blackbear/tools';
import type { ApplyResult } from '../update.js';

export interface UpdateDeps {
  fetch?: typeof fetch;
  /** The script being run (default `process.argv[1]`): tells how Blackbear was installed. */
  entry?: string;
  /** Test hook: runs the installer script. */
  run?: RunInstaller;
}

export function updateContext(runtime: Runtime, deps: UpdateDeps = {}): UpdateContext {
  return {
    policy: runtime.policy.updates,
    current: cliVersion(),
    home: userHomeDir(runtime.io.env),
    platform: process.platform,
    fetch: deps.fetch ?? fetch,
    logger: runtime.logger,
  };
}

/** One line on the result of a check, for the terminal and doctor. */
export function checkText(check: UpdateCheck, current: string): string {
  const trust = check.signed ? '서명 확인됨' : '서명 없음, 체크섬만';
  const missing = check.listMissing
    ? ' - 미러에 서명된 목록(release.json)이 없어 자동 설치하지 않고 알리기만 합니다. 관리 PC에서 prepare-policy를 실행해 release.json을 올리세요'
    : '';
  switch (check.status) {
    case 'off':
      return '업데이트 확인이 꺼져 있습니다(관리자 정책 updates).';
    case 'error':
      return `업데이트를 확인하지 못했습니다: ${check.error ?? '알 수 없는 오류'}`;
    case 'none':
      return `최신 버전입니다 (${current}, 미러 ${check.latest ?? '?'} · ${trust})${missing}`;
    case 'available':
      return `새 버전 ${check.target ?? '?'}이 있습니다 (지금 ${current} · ${trust})${missing}`;
  }
}

/** What happened to the install, for the person at the terminal. */
function applyText(result: ApplyResult, version: string, home: string): string {
  if (result.ok) return `흑곰 ${version}을 설치했습니다. 다음에 실행하면 새 버전입니다.`;
  if (result.reason === 'busy') {
    return `다른 흑곰 창 ${result.others}개가 열려 있어 설치하지 않았습니다. 모두 닫고 다시 blackbear update 를 실행하세요.`;
  }
  return `설치하지 못해 이전 버전을 그대로 둡니다. 기록: ${installLogPath(home)}`;
}

/** `blackbear update check`: asks the mirror, installs nothing. */
export async function updateCheck(runtime: Runtime, deps: UpdateDeps = {}): Promise<number> {
  const ctx = updateContext(runtime, deps);
  const check = await checkForUpdate(ctx);
  runtime.io.stdout.write(`${checkText(check, ctx.current)}\n`);
  if (check.status === 'off') return ExitCode.Denied;
  return check.status === 'error' ? ExitCode.Failure : ExitCode.Ok;
}

/** `blackbear update`: downloads, checks and installs a newer version after Blackbear exits. */
export async function updateInstall(runtime: Runtime, deps: UpdateDeps = {}): Promise<number> {
  const { io } = runtime;
  const ctx = updateContext(runtime, deps);
  const check = await checkForUpdate(ctx);
  io.stdout.write(`${checkText(check, ctx.current)}\n`);
  if (check.status === 'off') return ExitCode.Denied;
  if (check.status === 'error') return ExitCode.Failure;
  if (check.status === 'none') return ExitCode.Ok;
  // The policy names keys: an unsigned (checksum-only) version is told about, never installed.
  if (check.listMissing) return ExitCode.Failure;
  const install = installKind(deps.entry ?? process.argv[1] ?? '', ctx.platform);
  if (install.kind === 'dev') {
    io.stdout.write('개발 실행(저장소)이라 설치하지 않습니다.\n');
    return ExitCode.Ok;
  }
  if (install.kind === 'managed') {
    io.stdout.write(
      `관리자 배포(MSI 등)로 설치된 흑곰입니다(${install.dir}). 관리자 배포로 업데이트됩니다.\n`,
    );
    return ExitCode.Ok;
  }
  if (!selfUpdating(install)) return ExitCode.Ok;
  io.stdout.write(`${check.target ?? ''} 받는 중...\n`);
  const prepared = await downloadUpdate(ctx, check, install.kind === 'msi-user');
  if (!prepared.ok) {
    io.stderr.write(`업데이트하지 않았습니다: ${prepared.reason}\n`);
    return ExitCode.Failure;
  }
  io.stdout.write(
    `${prepared.value.version}을 받아 확인했습니다(${check.signed ? '서명·체크섬' : '체크섬'}). 설치하는 중...\n`,
  );
  const applied = await applyUpdate(ctx, prepared.value, install, deps.run);
  io.stdout.write(`${applyText(applied, prepared.value.version, ctx.home)}\n`);
  return applied.ok ? ExitCode.Ok : ExitCode.Failure;
}

/**
 * `updates.mode: "auto"` (signed lists only): after the TUI has closed, a newer
 * version found at start (or now) is downloaded, checked and installed.
 */
export async function installOnExit(
  runtime: Runtime,
  ctx: UpdateContext,
  found: UpdateCheck | null,
  deps: UpdateDeps = {},
): Promise<void> {
  if (ctx.policy.mode !== 'auto') return;
  const install = installKind(deps.entry ?? process.argv[1] ?? '', ctx.platform);
  if (!selfUpdating(install)) return;
  const check =
    found?.status === 'available'
      ? found
      : knownUpdate(ctx) !== null
        ? await checkForUpdate(ctx)
        : null;
  if (check?.status !== 'available' || !check.signed) return;
  const { io } = runtime;
  io.stderr.write(`흑곰 ${check.target ?? ''} 업데이트를 받는 중...\n`);
  const prepared = await downloadUpdate(ctx, check, install.kind === 'msi-user');
  if (!prepared.ok) {
    io.stderr.write(`업데이트하지 않았습니다: ${prepared.reason}\n`);
    return;
  }
  const applied = await applyUpdate(ctx, prepared.value, install, deps.run);
  io.stderr.write(`${applyText(applied, prepared.value.version, ctx.home)}\n`);
}

/** Set for the Blackbear started after an update at start: the version it came from. */
export const UPDATED_FROM_ENV = 'BLACKBEAR_UPDATED_FROM';

/**
 * `updates.mode: "auto"` at start (ADR 0039): before the screen opens, asks
 * the mirror (a few seconds at most) and installs a newer signed version right
 * away. Returns the installed version, after which the caller starts the new
 * Blackbear; null when there was nothing to do or it could not be done (the
 * running version then simply starts).
 */
export async function installOnStart(
  runtime: Runtime,
  ctx: UpdateContext,
  deps: UpdateDeps = {},
): Promise<string | null> {
  // Once per start: the Blackbear started after an update does not try again.
  if (runtime.io.env[UPDATED_FROM_ENV]) return null;
  if (ctx.policy.mode !== 'auto') return null;
  const install = installKind(deps.entry ?? process.argv[1] ?? '', ctx.platform);
  if (!selfUpdating(install)) return null;
  // A mirror that just failed is not waited for again at every start (10 minutes).
  const state = readUpdateState(ctx.home);
  const now = (ctx.now ? ctx.now() : new Date()).getTime();
  const failedLately =
    state.lastErrorAt !== undefined && now - Date.parse(state.lastErrorAt) < 10 * 60_000;
  if (failedLately && knownUpdate(ctx) === null) return null;
  const check = await checkForUpdate(ctx);
  if (check.status !== 'available' || !check.signed) return null;
  const { io } = runtime;
  io.stderr.write(`새 버전 ${check.target ?? ''}이 있어 설치하고 시작합니다. 받는 중...\n`);
  const prepared = await downloadUpdate(ctx, check, install.kind === 'msi-user');
  if (!prepared.ok) {
    io.stderr.write(`업데이트하지 않고 지금 버전으로 시작합니다: ${prepared.reason}\n`);
    return null;
  }
  io.stderr.write('설치하는 중...\n');
  const applied = await applyUpdate(ctx, prepared.value, install, deps.run);
  if (!applied.ok) {
    io.stderr.write(
      `${applyText(applied, prepared.value.version, ctx.home)} 지금 버전으로 시작합니다.\n`,
    );
    return null;
  }
  return prepared.value.version;
}

/**
 * `blackbear release sign <mirror folder> <private.pem> <kid> <expires YYYY-MM-DD>`:
 * writes the signed release list (`release.json`) from the folder's
 * `latest.txt` and `SHA256SUMS.txt` (made by `npm run mirror`).
 */
export function releaseSign(io: Io, args: readonly string[]): number {
  const [folderArg, keyFile, kid, expiresText] = args;
  if (!folderArg || !keyFile || !kid || !expiresText) {
    io.stderr.write(
      '사용법: blackbear release sign <미러 폴더> <개인키.pem> <키 ID> <만료일 YYYY-MM-DD>\n',
    );
    return ExitCode.Usage;
  }
  const expiresAt = new Date(`${expiresText}T23:59:59Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(expiresText) || Number.isNaN(expiresAt.getTime())) {
    io.stderr.write(`만료일 형식은 YYYY-MM-DD입니다: ${expiresText}\n`);
    return ExitCode.Usage;
  }
  const issuedAt = new Date();
  if (expiresAt.getTime() <= issuedAt.getTime()) {
    io.stderr.write('만료일이 이미 지났습니다.\n');
    return ExitCode.Usage;
  }
  const folder = resolve(io.cwd, folderArg);
  let version: string;
  let sums: Map<string, string>;
  let pem: string;
  try {
    version = readFileSync(join(folder, 'latest.txt'), 'utf8').trim();
    sums = parseSums(readFileSync(join(folder, 'SHA256SUMS.txt'), 'utf8'));
    pem = readFileSync(resolve(io.cwd, keyFile), 'utf8');
  } catch {
    io.stderr.write('미러 폴더의 latest.txt·SHA256SUMS.txt나 개인 키를 읽지 못했습니다.\n');
    return ExitCode.Failure;
  }
  if (!isVersion(version)) {
    io.stderr.write(`latest.txt의 버전 형식이 올바르지 않습니다: ${version}\n`);
    return ExitCode.Failure;
  }
  // Only this version's files: an older entry cannot be offered under the new list.
  const files = Object.fromEntries([...sums].filter(([name]) => name.includes(`-${version}-`)));
  if (Object.keys(files).length === 0) {
    io.stderr.write(`SHA256SUMS.txt에 ${version} 파일이 없습니다.\n`);
    return ExitCode.Failure;
  }
  let jws: ReturnType<typeof signReleaseList>;
  try {
    jws = signReleaseList(
      { version, issuedAt: issuedAt.toISOString(), expiresAt: expiresAt.toISOString(), files },
      pem,
      kid,
    );
  } catch {
    io.stderr.write('개인 키로 서명하지 못했습니다(Ed25519 PKCS#8 PEM이어야 함).\n');
    return ExitCode.Failure;
  }
  const out = join(folder, RELEASE_FILE);
  writeFileSync(out, `${JSON.stringify(jws, null, 2)}\n`);
  io.stdout.write(
    [
      `서명한 릴리스 목록: ${out}`,
      `  버전 ${version} · 파일 ${Object.keys(files).length}개 · 키 ${kid} · 만료 ${expiresAt.toISOString()}`,
      '  관리자 정책 updates.keys에 이 키의 공개 키가 있어야 PC가 받아들입니다.',
      '  새 버전을 올리거나 만료가 다가오면 다시 서명하세요.',
      '',
    ].join('\n'),
  );
  return ExitCode.Ok;
}
