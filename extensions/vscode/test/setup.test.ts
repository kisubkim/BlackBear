// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { describe, expect, it } from 'vitest';
import { locateBlackbear } from '../src/locate.js';
import {
  compareVersions,
  defaultInstallDir,
  installFailure,
  outdatedNotice,
  parseVersion,
  planCore,
  planQuestion,
} from '../src/setup.js';
import type { PlanInput } from '../src/setup.js';

const core = { version: '0.11.0', archive: 'Blackbear-0.11.0-win-x64.zip', sha256: 'x' };
const env = { LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local', HOME: '/home/u' };
const ZIP_DIR = 'C:\\Users\\u\\AppData\\Local\\Programs\\Blackbear';

function input(over: Partial<PlanInput>, files: string[] = []): PlanInput {
  return {
    bundled: core,
    found: undefined,
    installedVersion: undefined,
    configured: false,
    platform: 'win32',
    env,
    exists: (p) => files.includes(p),
    ...over,
  };
}

describe('the CLI shipped in the VSIX (ADR 0041)', () => {
  it('offers to install it per user when no CLI is found', () => {
    const plan = planCore(input({}));
    expect(plan).toEqual({ kind: 'install', dir: ZIP_DIR });
    expect(planQuestion(plan, '0.11.0')).toContain('관리자 권한이 필요 없고');
    expect(planCore(input({ platform: 'linux' }))).toEqual({
      kind: 'install',
      dir: '/home/u/.local/share/blackbear',
    });
  });

  it('uses a CLI of the same or a newer version, and anything when nothing is shipped', () => {
    const found = `${ZIP_DIR}\\blackbear.cmd`;
    expect(planCore(input({ found, installedVersion: '0.11.0' }))).toEqual({ kind: 'use' });
    expect(planCore(input({ found, installedVersion: '0.12.1' }))).toEqual({ kind: 'use' });
    expect(planCore(input({ found, installedVersion: undefined }))).toEqual({ kind: 'use' });
    expect(planCore(input({ bundled: undefined, found, installedVersion: '0.1.0' }))).toEqual({
      kind: 'use',
    });
    expect(planCore(input({ bundled: undefined }))).toEqual({ kind: 'none' });
  });

  it('updates only an older zip install, never an MSI or a configured path', () => {
    const found = `${ZIP_DIR}\\blackbear.cmd`;
    const zipFiles = [`${ZIP_DIR}\\uninstall.ps1`, `${ZIP_DIR}\\blackbear.mjs`];
    expect(planCore(input({ found, installedVersion: '0.10.3' }, zipFiles))).toEqual({
      kind: 'upgrade',
      dir: ZIP_DIR,
      from: '0.10.3',
    });
    const msi = planCore(
      input({ found, installedVersion: '0.10.3' }, [
        ...zipFiles,
        `${ZIP_DIR}\\installed-by-msi.txt`,
      ]),
    );
    expect(msi).toEqual({ kind: 'outdated', from: '0.10.3', reason: 'msi' });
    expect(outdatedNotice(msi, '0.11.0')).toContain('새 MSI');
    expect(
      planCore(input({ found, installedVersion: '0.10.3', configured: true }, zipFiles)),
    ).toMatchObject({ kind: 'outdated', reason: 'configured' });
    const pf = 'C:\\Program Files\\Blackbear\\blackbear.cmd';
    expect(planCore(input({ found: pf, installedVersion: '0.9.0' }))).toMatchObject({
      kind: 'outdated',
      reason: 'other',
    });
    // A blackbear.path that points nowhere is left to the locate message.
    expect(planCore(input({ configured: true }))).toEqual({ kind: 'none' });
  });

  it('finds a fresh per-user install that the running VS Code has not on its PATH', () => {
    const launcher = `${ZIP_DIR}\\blackbear.cmd`;
    const files = [launcher, `${ZIP_DIR}\\node\\node.exe`, `${ZIP_DIR}\\blackbear.mjs`];
    const located = locateBlackbear({
      configured: '',
      pathEnv: 'C:\\Windows',
      platform: 'win32',
      exists: (p) => files.includes(p),
      fallbacks: [launcher],
    });
    expect(located).toMatchObject({ ok: true, from: launcher });
    expect(defaultInstallDir('win32', env)).toBe(ZIP_DIR);
  });

  it('reads versions and explains installer failures', () => {
    expect(compareVersions('0.10.3', '0.9.12')).toBeGreaterThan(0);
    expect(compareVersions('0.10.3', '0.10.3')).toBe(0);
    expect(parseVersion('0.10.3\r\n')).toBe('0.10.3');
    expect(parseVersion('흑곰')).toBeUndefined();
    expect(installFailure(3, 'BUSY 1')).toContain('흑곰 창을 모두 닫고');
    expect(installFailure(1, 'a\n\nb\n오류: 실패\n')).toContain('오류: 실패');
  });
});
