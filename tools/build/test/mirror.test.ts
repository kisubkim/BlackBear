// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { mergeSums, mirrorUrl, pointAtMirror } from '../mirror.mjs';

const root = join(__dirname, '..', '..', '..');

describe('company mirror (npm run mirror)', () => {
  it('accepts plain http(s) folder URLs only', () => {
    expect(mirrorUrl('https://files.corp.local/blackbear/')).toBe(
      'https://files.corp.local/blackbear',
    );
    expect(mirrorUrl('http://10.0.0.5:8080/bb')).toBe('http://10.0.0.5:8080/bb');
    for (const bad of [
      'ftp://files/bb',
      'file:///C:/bb',
      'https://user:pw@files/bb',
      'https://files/bb?x=1',
      "https://files/bb'$(calc)",
      'not a url',
    ]) {
      expect(() => mirrorUrl(bad), bad).toThrow();
    }
  });

  it('points both installers at the mirror', () => {
    const url = 'https://files.corp.local/blackbear';
    const ps1 = pointAtMirror(
      readFileSync(join(root, 'install', 'get.ps1'), 'utf8'),
      "$mirror = ''",
      `$mirror = '${url}'`,
    );
    expect(ps1).toContain(`$mirror = '${url}'`);
    expect(ps1).toContain('if (-not $base) { $base = $mirror }');
    const sh = pointAtMirror(
      readFileSync(join(root, 'install', 'get.sh'), 'utf8'),
      "MIRROR=''",
      `MIRROR='${url}'`,
    );
    expect(sh).toContain(`MIRROR='${url}'`);
    expect(sh).toContain('BASE=${BLACKBEAR_DOWNLOAD_BASE:-$MIRROR}');
    expect(() => pointAtMirror('nothing here', "MIRROR=''", 'x')).toThrow();
  });

  it('keeps the checksums of older versions', () => {
    const a = 'a'.repeat(64);
    const b = 'b'.repeat(64);
    const c = 'c'.repeat(64);
    const merged = mergeSums(
      `${a}  Blackbear-0.3.0-win-x64.zip\n${b}  Blackbear-0.3.1-win-x64.zip\n`,
      `${c}  Blackbear-0.3.1-win-x64.zip\n`,
    );
    expect(merged).toBe(`${a}  Blackbear-0.3.0-win-x64.zip\n${c}  Blackbear-0.3.1-win-x64.zip\n`);
  });
});
