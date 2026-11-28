// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { posix, win32 } from 'node:path';

/**
 * The Blackbear CLI shipped inside the platform VSIX (ADR 0041): `core/core.json`
 * names the release archive next to it (the same zip/tar.gz as the release) and
 * its sha256. The extension installs it per user on first use, so the terminal,
 * the app list and automatic updates all work as with the zip installer.
 */
export interface CoreInfo {
  version: string;
  /** File name of the archive in the extension's `core` folder. */
  archive: string;
  sha256: string;
  /** `process.platform` the archive is for (win32, linux). */
  platform?: string;
}

/** What the extension does about the CLI before it starts. */
export type CorePlan =
  /** Use the CLI that was found (same version as the extension or newer, or nothing to offer). */
  | { kind: 'use' }
  /** No CLI found: offer to install the shipped one in `dir`. */
  | { kind: 'install'; dir: string }
  /** An older per-user (zip) install in `dir`: offer to update it. */
  | { kind: 'upgrade'; dir: string; from: string }
  /** Older, but not this extension's to replace (MSI, managed, or `blackbear.path`). */
  | { kind: 'outdated'; from: string; reason: 'msi' | 'configured' | 'other' }
  /** No CLI and nothing shipped (the generic VSIX): the locate message stands. */
  | { kind: 'none' };

export interface PlanInput {
  bundled: CoreInfo | undefined;
  /** Launcher that was found (after symlinks are resolved), if any. */
  found: string | undefined;
  /** `found --version`, if it answered. */
  installedVersion: string | undefined;
  /** `blackbear.path` is set. */
  configured: boolean;
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  exists: (path: string) => boolean;
}

/** Compares x.y.z versions; anything unreadable counts as 0. */
export function compareVersions(a: string, b: string): number {
  const parts = (v: string) => v.split('.').map((n) => Number.parseInt(n, 10) || 0);
  const x = parts(a);
  const y = parts(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/** Where the zip installer puts Blackbear for this user. */
export function defaultInstallDir(platform: NodeJS.Platform, env: NodeJS.ProcessEnv): string {
  if (platform === 'win32') {
    const local = env['LOCALAPPDATA'] ?? win32.join(env['USERPROFILE'] ?? '', 'AppData', 'Local');
    return win32.join(local, 'Programs', 'Blackbear');
  }
  return posix.join(env['HOME'] ?? '', '.local', 'share', 'blackbear');
}

/** The launcher inside an install folder. */
export function launcherIn(dir: string, platform: NodeJS.Platform): string {
  return platform === 'win32' ? win32.join(dir, 'blackbear.cmd') : posix.join(dir, 'blackbear');
}

export function planCore(input: PlanInput): CorePlan {
  const { bundled, found, platform } = input;
  if (!bundled) return found ? { kind: 'use' } : { kind: 'none' };
  if (!found) {
    // A set but missing blackbear.path is the person's choice; the locate message says so.
    return input.configured
      ? { kind: 'none' }
      : { kind: 'install', dir: defaultInstallDir(platform, input.env) };
  }
  const from = input.installedVersion;
  // A CLI that does not tell its version is started as is; its own error explains more.
  if (!from || compareVersions(from, bundled.version) >= 0) return { kind: 'use' };
  if (input.configured) return { kind: 'outdated', from, reason: 'configured' };
  const path = platform === 'win32' ? win32 : posix;
  const dir = path.dirname(found);
  if (input.exists(path.join(dir, 'installed-by-msi.txt'))) {
    return { kind: 'outdated', from, reason: 'msi' };
  }
  // Only a folder the zip installer made (it carries the uninstaller) is updated here.
  const uninstaller = platform === 'win32' ? 'uninstall.ps1' : 'uninstall.sh';
  if (input.exists(path.join(dir, uninstaller)) && input.exists(path.join(dir, 'blackbear.mjs'))) {
    return { kind: 'upgrade', dir, from };
  }
  return { kind: 'outdated', from, reason: 'other' };
}

/** The question shown before installing or updating. */
export function planQuestion(plan: CorePlan, version: string): string | undefined {
  if (plan.kind === 'install') {
    return `흑곰 CLI가 이 PC에 없습니다. 이 확장에 들어 있는 흑곰 ${version}을 설치할까요?\n\n설치 위치: ${plan.dir}\n사용자 폴더에 설치하므로 관리자 권한이 필요 없고, 터미널에서도 blackbear 명령으로 쓸 수 있습니다. Windows 앱 목록에서 지울 수 있습니다.`;
  }
  if (plan.kind === 'upgrade') {
    return `설치된 흑곰(${plan.from})이 확장(${version})보다 낮습니다. ${version}으로 업데이트할까요?\n\n설치 위치: ${plan.dir}\n터미널에서 쓰는 흑곰도 함께 바뀝니다. 열려 있는 흑곰 창은 먼저 닫아 주세요.`;
  }
  return undefined;
}

/** A notice for a CLI that is older but stays as it is. */
export function outdatedNotice(plan: CorePlan, version: string): string | undefined {
  if (plan.kind !== 'outdated') return undefined;
  const how =
    plan.reason === 'msi'
      ? '새 MSI로 업데이트하세요(관리자가 배포한 경우 관리자에게 문의).'
      : plan.reason === 'configured'
        ? '설정 blackbear.path가 가리키는 흑곰을 업데이트하거나 그 설정을 비우세요.'
        : '그 흑곰을 업데이트하세요.';
  return `설치된 흑곰(${plan.from})이 확장(${version})보다 낮습니다. 일부 기능이 동작하지 않을 수 있습니다. ${how}`;
}

/** Explains an installer exit code (install-core.ps1: 3 = Blackbear is running). */
export function installFailure(code: number | null, output: string): string {
  if (code === 3) {
    return '흑곰이 실행 중이라 설치하지 못했습니다. 터미널의 흑곰 창을 모두 닫고 "흑곰: 흑곰 CLI 설치/업데이트"를 다시 실행하세요.';
  }
  const last = output
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l !== '')
    .slice(-3)
    .join(' / ');
  return `흑곰 설치에 실패했습니다(코드 ${String(code)}). ${last}`.trim();
}

/** Reads a `blackbear --version` answer. */
export function parseVersion(out: string): string | undefined {
  const line = out.trim().split(/\r?\n/)[0]?.trim() ?? '';
  return /^\d+\.\d+\.\d+$/.test(line) ? line : undefined;
}
