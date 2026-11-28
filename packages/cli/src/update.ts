// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import {
  RELEASE_FAILURE_TEXT,
  RELEASE_FILE,
  recordAudit,
  targetVersion,
  verifyReleaseList,
} from '@blackbear/policy';
import type { UpdatePolicy } from '@blackbear/policy';
import type { Logger } from '@blackbear/telemetry';
import { runInstaller } from '@blackbear/tools';
import type { RunInstaller } from '@blackbear/tools';

/**
 * Update checks and installs (ADR 0015). Blackbear fetches only from the
 * mirror folder in the admin policy, never follows redirects, checks the
 * signed release list (or, without keys, the mirror's checksums) and installs
 * only a higher version, through the package's own per-user installer.
 */

export const MAX_PACKAGE_BYTES = 200 * 1024 * 1024;
const MAX_LIST_BYTES = 1024 * 1024;
const CHECK_TIMEOUT_MS = 5_000;
const DOWNLOAD_TIMEOUT_MS = 10 * 60_000;
const STATE_FILE = 'update-state.json';

export interface UpdateContext {
  policy: UpdatePolicy;
  /** Version running now. */
  current: string;
  /** `~/.blackbear`: state, downloads and the install log. */
  home: string;
  platform: NodeJS.Platform;
  fetch: typeof fetch;
  logger: Logger;
  now?: () => Date;
}

export interface UpdateCheck {
  status: 'off' | 'none' | 'available' | 'error';
  latest: string | null;
  /** Version to install: higher than the running one, within the pinned version. */
  target: string | null;
  /** True when the release list was signed by a key from the policy. */
  signed: boolean;
  /** Expected SHA-256 by file name. */
  sums: ReadonlyMap<string, string>;
  error?: string;
  /**
   * The policy wants a signed list but the mirror has no release.json: the
   * version was found by checksums, to tell about only (never installed).
   */
  listMissing?: boolean;
}

interface UpdateState {
  lastCheck?: string;
  latest?: string;
  /** Whether `latest` came from a signed release list (automatic installs need it). */
  signed?: boolean;
  /** The last check that failed, and why (shown by doctor and /status). */
  lastError?: string;
  lastErrorAt?: string;
}

/** After a failed check the next start tries again after this long, not a whole interval. */
const RETRY_AFTER_ERROR_MS = 10 * 60_000;

const now = (ctx: UpdateContext): Date => (ctx.now ? ctx.now() : new Date());

export function readUpdateState(home: string): UpdateState {
  try {
    const raw = JSON.parse(readFileSync(join(home, STATE_FILE), 'utf8')) as unknown;
    if (typeof raw !== 'object' || raw === null) return {};
    const { lastCheck, latest, signed, lastError, lastErrorAt } = raw as Record<string, unknown>;
    return {
      ...(typeof lastCheck === 'string' ? { lastCheck } : {}),
      ...(typeof latest === 'string' ? { latest } : {}),
      ...(typeof signed === 'boolean' ? { signed } : {}),
      ...(typeof lastError === 'string' ? { lastError } : {}),
      ...(typeof lastErrorAt === 'string' ? { lastErrorAt } : {}),
    };
  } catch {
    return {};
  }
}

function writeUpdateState(home: string, state: UpdateState): void {
  try {
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, STATE_FILE), `${JSON.stringify(state)}\n`);
  } catch {
    // Only the check interval depends on it.
  }
}

/** True when the last check is older than the admin's interval (or there was none). */
export function checkDue(ctx: UpdateContext): boolean {
  if (ctx.policy.mode === 'off') return false;
  const state = readUpdateState(ctx.home);
  const failed = Date.parse(state.lastErrorAt ?? '');
  if (!Number.isNaN(failed)) return now(ctx).getTime() - failed >= RETRY_AFTER_ERROR_MS;
  const last = Date.parse(state.lastCheck ?? '');
  if (Number.isNaN(last)) return true;
  return now(ctx).getTime() - last >= ctx.policy.checkIntervalHours * 3_600_000;
}

/** The version a previous check found, if it is still worth installing. */
export function knownUpdate(ctx: UpdateContext): string | null {
  if (ctx.policy.mode === 'off') return null;
  const latest = readUpdateState(ctx.home).latest;
  return latest ? targetVersion(ctx.current, latest, ctx.policy.version) : null;
}

/** A file from the mirror folder, read up to `maxBytes`; redirects are refused. */
async function fetchFromMirror(
  ctx: UpdateContext,
  name: string,
  maxBytes: number,
  timeoutMs: number,
): Promise<Buffer> {
  const source = ctx.policy.source;
  if (source === null) throw new Error('업데이트가 꺼져 있습니다');
  const response = await ctx.fetch(`${source}/${encodeURIComponent(name)}`, {
    redirect: 'manual',
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (response.status >= 300 && response.status < 400) {
    throw new Error(`미러가 다른 주소로 보내려 해서 따르지 않았습니다 (HTTP ${response.status})`);
  }
  if (!response.ok) throw new Error(`${name}: HTTP ${response.status}`);
  const declared = Number(response.headers.get('content-length') ?? '0');
  if (declared > maxBytes) throw new Error(`${name}: 크기 한도(${maxBytes}바이트)를 넘습니다`);
  const chunks: Buffer[] = [];
  let size = 0;
  const reader = response.body?.getReader();
  if (!reader) return Buffer.alloc(0);
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      throw new Error(`${name}: 크기 한도(${maxBytes}바이트)를 넘습니다`);
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks);
}

/** `SHA256SUMS.txt` lines as a map from file name to digest. */
export function parseSums(text: string): Map<string, string> {
  const sums = new Map<string, string>();
  for (const line of text.split('\n')) {
    const match = /^([0-9a-f]{64}) [ *]?(\S+)$/.exec(line.trim());
    if (match?.[1] && match[2]) sums.set(match[2], match[1]);
  }
  return sums;
}

const NO_SUMS: ReadonlyMap<string, string> = new Map();

export async function checkForUpdate(ctx: UpdateContext): Promise<UpdateCheck> {
  const { policy } = ctx;
  const off: UpdateCheck = {
    status: 'off',
    latest: null,
    target: null,
    signed: false,
    sums: NO_SUMS,
  };
  if (policy.mode === 'off') return off;
  let signed = policy.keys.length > 0;
  let listMissing = false;
  try {
    let latest: string;
    let sums: ReadonlyMap<string, string>;
    let list: Buffer | null = null;
    if (signed) {
      try {
        list = await fetchFromMirror(ctx, RELEASE_FILE, MAX_LIST_BYTES, CHECK_TIMEOUT_MS);
      } catch (error) {
        // No signed list on the mirror: look by checksums, to tell about only.
        if (!(error instanceof Error && /HTTP 404/.test(error.message))) throw error;
        signed = false;
        listMissing = true;
      }
    }
    if (list) {
      const raw = JSON.parse(list.toString('utf8')) as unknown;
      const verified = verifyReleaseList(raw, policy.keys, now(ctx));
      if (!verified.ok) {
        recordAudit(ctx.logger, {
          type: 'update.rejected',
          version: null,
          reason: verified.reason,
        });
        throw new Error(RELEASE_FAILURE_TEXT[verified.reason]);
      }
      latest = verified.value.version;
      sums = new Map(Object.entries(verified.value.files));
    } else {
      latest = (await fetchFromMirror(ctx, 'latest.txt', 1_024, CHECK_TIMEOUT_MS))
        .toString('utf8')
        .trim();
      sums = parseSums(
        (await fetchFromMirror(ctx, 'SHA256SUMS.txt', MAX_LIST_BYTES, CHECK_TIMEOUT_MS)).toString(
          'utf8',
        ),
      );
    }
    const target = targetVersion(ctx.current, latest, policy.version);
    recordAudit(ctx.logger, {
      type: 'update.checked',
      current: ctx.current,
      latest,
      signed,
      ok: true,
    });
    // A good check clears the last error.
    writeUpdateState(ctx.home, { lastCheck: now(ctx).toISOString(), latest, signed });
    return {
      status: target ? 'available' : 'none',
      latest,
      target,
      signed,
      sums,
      ...(listMissing ? { listMissing } : {}),
    };
  } catch (error) {
    recordAudit(ctx.logger, {
      type: 'update.checked',
      current: ctx.current,
      latest: null,
      signed,
      ok: false,
    });
    // A failed check is retried after a short wait (not a whole interval), and its reason is kept.
    const previous = readUpdateState(ctx.home);
    writeUpdateState(ctx.home, {
      ...(previous.lastCheck ? { lastCheck: previous.lastCheck } : {}),
      ...(previous.latest ? { latest: previous.latest } : {}),
      ...(previous.signed !== undefined ? { signed: previous.signed } : {}),
      lastError: error instanceof Error ? error.message : String(error),
      lastErrorAt: now(ctx).toISOString(),
    });
    return {
      ...off,
      status: 'error',
      signed,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

/**
 * The release package for this platform, or null where there is none: the
 * MSI for a per-user MSI installation (ADR 0032), else the zip or tarball.
 */
export function packageName(
  version: string,
  platform: NodeJS.Platform,
  msi = false,
): string | null {
  if (platform === 'win32') {
    return msi ? `Blackbear-${version}-x64.msi` : `Blackbear-${version}-win-x64.zip`;
  }
  if (platform === 'linux') return `Blackbear-${version}-linux-x64.tar.gz`;
  return null;
}

export type InstallKind =
  | { kind: 'user'; dir: string }
  | { kind: 'msi-user'; dir: string }
  | { kind: 'managed'; dir: string }
  | { kind: 'dev' };

/** Left by the MSI in its install folder (tools/build/package.mjs). */
export const MSI_MARKER = 'installed-by-msi.txt';

const underFolder = (dir: string, folder: string | undefined): boolean =>
  folder !== undefined &&
  folder !== '' &&
  dir.toLowerCase().startsWith(`${folder.replace(/[\\/]+$/, '').toLowerCase()}\\`);

/**
 * How the running Blackbear was installed, from the script it runs
 * (`process.argv[1]`):
 * - `user`: the zip or tarball installer, which leaves its own uninstaller;
 * - `msi-user`: the MSI per user (ADR 0032), updated with the next MSI;
 * - `managed`: the MSI for the whole PC (Program Files), which only an
 *   administrator can replace, or any other install without an uninstaller.
 */
export function installKind(
  entry: string,
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv = process.env,
): InstallKind {
  if (basename(entry) !== 'blackbear.mjs') return { kind: 'dev' };
  const dir = dirname(entry);
  if (platform === 'win32' && existsSync(join(dir, MSI_MARKER))) {
    const machine = underFolder(dir, env['ProgramFiles']) || underFolder(dir, env['ProgramW6432']);
    return machine ? { kind: 'managed', dir } : { kind: 'msi-user', dir };
  }
  const uninstaller = platform === 'win32' ? 'uninstall.ps1' : 'uninstall.sh';
  return existsSync(join(dir, uninstaller)) ? { kind: 'user', dir } : { kind: 'managed', dir };
}

/** Whether Blackbear can install a new version itself (zip/tarball or per-user MSI). */
export const selfUpdating = (
  install: InstallKind,
): install is { kind: 'user'; dir: string } | { kind: 'msi-user'; dir: string } =>
  install.kind === 'user' || install.kind === 'msi-user';

export interface PreparedUpdate {
  version: string;
  file: string;
  staging: string;
}

/** Downloads the package for `check.target` and checks its SHA-256. */
export async function downloadUpdate(
  ctx: UpdateContext,
  check: UpdateCheck,
  msi = false,
): Promise<{ ok: true; value: PreparedUpdate } | { ok: false; reason: string }> {
  const version = check.target;
  const name = version ? packageName(version, ctx.platform, msi) : null;
  if (!version || !name) return { ok: false, reason: '이 PC용 배포 파일이 없습니다' };
  const expected = check.sums.get(name);
  if (!expected) {
    recordAudit(ctx.logger, { type: 'update.rejected', version, reason: 'no_checksum' });
    return { ok: false, reason: `${name}의 체크섬이 목록에 없습니다` };
  }
  let data: Buffer;
  try {
    data = await fetchFromMirror(ctx, name, MAX_PACKAGE_BYTES, DOWNLOAD_TIMEOUT_MS);
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
  if (createHash('sha256').update(data).digest('hex') !== expected) {
    recordAudit(ctx.logger, { type: 'update.rejected', version, reason: 'checksum_mismatch' });
    return { ok: false, reason: '받은 파일의 체크섬이 맞지 않아 쓰지 않았습니다' };
  }
  const staging = join(ctx.home, 'updates', version);
  rmSync(staging, { recursive: true, force: true });
  mkdirSync(staging, { recursive: true });
  const file = join(staging, name);
  writeFileSync(file, data);
  recordAudit(ctx.logger, { type: 'update.verified', version, signed: check.signed });
  return { ok: true, value: { version, file, staging } };
}

/**
 * Windows. Other Blackbear windows from the install folder must be closed
 * (their node.exe is locked); this one is moved aside with the whole folder,
 * which Windows allows for a running program. The package's own per-user
 * installer then writes the folder anew; if it fails, the old folder is put
 * back. Folders moved aside earlier are removed once nothing runs from them.
 * Prints OK, BUSY <count> or FAILED <code> as its last line.
 */
export const APPLY_PS1 = `param([string]$Zip, [string]$Dir, [string]$Staging, [int]$Self)
$ErrorActionPreference = 'Stop'
$others = @(Get-Process node -ErrorAction SilentlyContinue | Where-Object {
  $_.Id -ne $Self -and $_.Path -and $_.Path.StartsWith($Dir + '\\', [StringComparison]::OrdinalIgnoreCase) })
if ($others.Count -gt 0) { Write-Output "BUSY $($others.Count)"; exit 3 }
$parent = Split-Path -Parent $Dir
Get-ChildItem -Directory -Force $parent -Filter '.blackbear-old-*' -ErrorAction SilentlyContinue |
  Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
$extracted = Join-Path $Staging 'package'
Expand-Archive -LiteralPath $Zip -DestinationPath $extracted -Force
$pkg = Get-ChildItem -Directory $extracted | Select-Object -First 1
$old = Join-Path $parent ('.blackbear-old-' + [Guid]::NewGuid().ToString('N').Substring(0, 8))
# The app list entry of this folder is written again with the new version; none is made (ADR 0040).
$appArgs = @('-NoAppEntry')
$entry = Get-ChildItem 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall' -ErrorAction SilentlyContinue |
  Where-Object {
    $e = Get-ItemProperty -LiteralPath $_.PSPath -ErrorAction SilentlyContinue
    $e.DisplayName -eq 'Blackbear' -and "$($e.InstallLocation)".TrimEnd('\\') -ieq $Dir.TrimEnd('\\')
  } | Select-Object -First 1
if ($entry) { $appArgs = @('-AppKeyName', $entry.PSChildName) }
Move-Item -LiteralPath $Dir -Destination $old
& powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $pkg.FullName 'install.ps1') -Dir $Dir -NoPath @appArgs
$code = $LASTEXITCODE
if ($code -ne 0) {
  if (Test-Path -LiteralPath $Dir) { Remove-Item -Recurse -Force -LiteralPath $Dir }
  Move-Item -LiteralPath $old -Destination $Dir
  Write-Output "FAILED $code"
  exit 1
}
Remove-Item -Recurse -Force -LiteralPath $extracted, $Zip
Remove-Item -Recurse -Force -LiteralPath $old -ErrorAction SilentlyContinue
Write-Output 'OK'
`;

/**
 * Windows, per-user MSI (ADR 0032): like APPLY_PS1, the folder is moved aside
 * first, so no file is in use; the new MSI then upgrades the installation per
 * user (no administrator) into the same folder. On failure the old folder is
 * put back. Prints OK, BUSY <count> or FAILED <code> as its last line.
 */
export const APPLY_MSI_PS1 = `param([string]$Msi, [string]$Dir, [string]$Staging, [int]$Self, [string]$Bb)
$ErrorActionPreference = 'Stop'
$others = @(Get-Process node -ErrorAction SilentlyContinue | Where-Object {
  $_.Id -ne $Self -and $_.Path -and $_.Path.StartsWith($Dir + '\\', [StringComparison]::OrdinalIgnoreCase) })
if ($others.Count -gt 0) { Write-Output "BUSY $($others.Count)"; exit 3 }
$parent = Split-Path -Parent $Dir
Get-ChildItem -Directory -Force $parent -Filter '.blackbear-old-*' -ErrorAction SilentlyContinue |
  Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
$old = Join-Path $parent ('.blackbear-old-' + [Guid]::NewGuid().ToString('N').Substring(0, 8))
Move-Item -LiteralPath $Dir -Destination $old
$log = Join-Path $Staging 'msi.log'
$msiArgs = '/i "' + $Msi + '" /qn /norestart MSIINSTALLPERUSER=1 ALLUSERS=2 INSTALLFOLDER="' + $Dir + '" BB=' + $Bb + ' /l*v "' + $log + '"'
$p = Start-Process msiexec.exe -ArgumentList $msiArgs -Wait -PassThru -WindowStyle Hidden
$code = $p.ExitCode
# 3010: installed, Windows wants a restart for something else.
if (($code -ne 0 -and $code -ne 3010) -or -not (Test-Path -LiteralPath (Join-Path $Dir 'blackbear.mjs'))) {
  if (Test-Path -LiteralPath $Dir) { Remove-Item -Recurse -Force -LiteralPath $Dir }
  Move-Item -LiteralPath $old -Destination $Dir
  Write-Output "FAILED $code"
  exit 1
}
Remove-Item -Force -LiteralPath $Msi
Remove-Item -Recurse -Force -LiteralPath $old -ErrorAction SilentlyContinue
Write-Output 'OK'
`;

/** Linux: files in use can be replaced; the package's installer runs as is. */
export const APPLY_SH = `set -eu
DIR=$1 FILE=$2 STAGING=$3
mkdir -p "$STAGING/package"
tar -xzf "$FILE" -C "$STAGING/package"
BLACKBEAR_INSTALL_DIR="$DIR" sh "$STAGING"/package/Blackbear-*/install.sh
rm -rf "$STAGING/package" "$FILE"
echo OK
`;

/** What the installer printed, kept for the person and for support. */
export function installLogPath(home: string): string {
  return join(home, 'updates', 'install.log');
}

const INSTALL_TIMEOUT_MS = 5 * 60_000;

export type ApplyResult =
  { ok: true } | { ok: false; reason: 'busy'; others: number } | { ok: false; reason: 'failed' };

/**
 * Installs a downloaded, checked package into the per-user folder `dir`, now:
 * with the next MSI for a per-user MSI installation, else with the package's
 * own installer.
 */
export async function applyUpdate(
  ctx: UpdateContext,
  prepared: PreparedUpdate,
  install: { kind: 'user' | 'msi-user'; dir: string },
  run: RunInstaller = runInstaller,
): Promise<ApplyResult> {
  const { dir } = install;
  let result: { code: number | null; output: string };
  if (install.kind === 'msi-user') {
    const script = join(prepared.staging, 'apply-msi.ps1');
    writeFileSync(script, `${String.fromCharCode(0xfeff)}${APPLY_MSI_PS1}`);
    result = await run(
      'powershell.exe',
      [
        '-NoProfile',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        script,
        '-Msi',
        prepared.file,
        '-Dir',
        dir,
        '-Staging',
        prepared.staging,
        '-Self',
        String(process.pid),
        '-Bb',
        // The MSI does not remember BB=0 across an upgrade.
        existsSync(join(dir, 'bb', 'bb.cmd')) ? '1' : '0',
      ],
      INSTALL_TIMEOUT_MS,
    );
  } else if (ctx.platform === 'win32') {
    const script = join(prepared.staging, 'apply.ps1');
    // A BOM, so Windows PowerShell reads the script as UTF-8.
    writeFileSync(script, `${String.fromCharCode(0xfeff)}${APPLY_PS1}`);
    result = await run(
      'powershell.exe',
      [
        '-NoProfile',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        script,
        '-Zip',
        prepared.file,
        '-Dir',
        dir,
        '-Staging',
        prepared.staging,
        '-Self',
        String(process.pid),
      ],
      INSTALL_TIMEOUT_MS,
    );
  } else {
    const script = join(prepared.staging, 'apply.sh');
    writeFileSync(script, APPLY_SH);
    result = await run('sh', [script, dir, prepared.file, prepared.staging], INSTALL_TIMEOUT_MS);
  }
  try {
    writeFileSync(installLogPath(ctx.home), result.output);
  } catch {
    // The log is a convenience.
  }
  const last = result.output.trim().split('\n').at(-1)?.trim() ?? '';
  const busy = /^BUSY (\d+)$/.exec(last);
  const ok = result.code === 0 && last === 'OK';
  recordAudit(ctx.logger, {
    type: 'update.installed',
    version: prepared.version,
    kind: ctx.platform === 'win32' ? 'windows' : 'linux',
    ok,
  });
  if (ok) return { ok: true };
  if (busy) return { ok: false, reason: 'busy', others: Number(busy[1]) };
  return { ok: false, reason: 'failed' };
}
