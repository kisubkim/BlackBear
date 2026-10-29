// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { checkComponents, checkFirstParty } from '../src/check.js';
import { runLicenseCheck } from '../src/license-check.js';
import { buildNotices, flattenNpmLs } from '../src/notices.js';
import { classifyLicense, loadPolicy, parsePolicy } from '../src/policy.js';
import { componentsFromCycloneDx } from '../src/sbom.js';
import type { Component } from '../src/sbom.js';
import { parseSpdx } from '../src/spdx.js';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const policy = loadPolicy(join(ROOT, 'license-policy.json'));

function comp(name: string, license: string | undefined, version = '1.0.0'): Component {
  return { ref: `${name}@${version}`, name, version, license };
}

function cdx(components: Component[]): unknown {
  return {
    bomFormat: 'CycloneDX',
    components: components.map((c) => ({
      'bom-ref': c.ref,
      name: c.name.includes('/') ? c.name.split('/')[1] : c.name,
      version: c.version,
      ...(c.license === undefined
        ? {}
        : {
            licenses: c.license.includes(' ')
              ? [{ expression: c.license }]
              : [{ license: { id: c.license } }],
          }),
    })),
  };
}

describe('SPDX expressions', () => {
  it('parses precedence WITH > AND > OR', () => {
    expect(parseSpdx('MIT OR Apache-2.0 AND BSD-3-Clause')).toEqual({
      ok: true,
      node: {
        kind: 'or',
        left: { kind: 'license', id: 'MIT' },
        right: {
          kind: 'and',
          left: { kind: 'license', id: 'Apache-2.0' },
          right: { kind: 'license', id: 'BSD-3-Clause' },
        },
      },
    });
    expect(parseSpdx('GPL-2.0-only WITH Classpath-exception-2.0')).toMatchObject({
      ok: true,
      node: { kind: 'with' },
    });
  });

  it.each(['', '(MIT', 'MIT OR', 'AND MIT', 'MIT WITH', 'MIT; rm -rf'])('rejects %j', (expr) => {
    expect(parseSpdx(expr).ok).toBe(false);
  });
});

describe('classifyLicense', () => {
  it.each([
    ['MIT', 'allowed'],
    ['apache-2.0', 'allowed'],
    ['ISC', 'reviewed'],
    ['(MIT OR CC0-1.0)', 'allowed'],
    ['(MIT OR GPL-3.0-only)', 'allowed'], // licensee may choose MIT
    ['(MIT AND GPL-3.0-only)', 'forbidden'],
    ['GPL-3.0-only', 'forbidden'],
    ['GPL-2.0+', 'forbidden'],
    ['AGPL-3.0-or-later', 'forbidden'],
    ['SSPL-1.0', 'forbidden'],
    ['LGPL-2.1-only', 'review-required'],
    ['MPL-2.0', 'review-required'],
    // A review of the exact license settles it; other versions of the family still need one.
    ['EPL-2.0', 'reviewed'],
    ['EPL-1.0', 'review-required'],
    ['Unlicense', 'reviewed'],
    ['Apache-2.0 WITH LLVM-exception', 'review-required'],
    ['GPL-2.0-only WITH Classpath-exception-2.0', 'forbidden'],
    ['UNLICENSED', 'unknown'],
    ['SEE LICENSE IN LICENSE.txt', 'unknown'],
    [undefined, 'unknown'],
  ])('%s -> %s', (license, verdict) => {
    expect(classifyLicense(license, policy)).toBe(verdict);
  });
});

describe('checkComponents', () => {
  it('fails on a forbidden license in shipped dependencies', () => {
    const prod = [comp('ok', 'MIT'), comp('bad', 'GPL-3.0-only')];
    const result = checkComponents(prod, prod, policy);
    expect(result.violations.map((v) => v.ref)).toEqual(['bad@1.0.0']);
  });

  it('fails on a forbidden license even in dev-only dependencies', () => {
    const result = checkComponents([], [comp('devtool', 'AGPL-3.0-only')], policy);
    expect(result.violations).toMatchObject([
      { ref: 'devtool@1.0.0', scope: 'dev', verdict: 'forbidden' },
    ]);
  });

  it('fails on unknown or review-required licenses only when shipped', () => {
    const prod = [comp('lib-unknown', undefined), comp('lib-mpl', 'MPL-2.0')];
    const all = [...prod, comp('dev-unknown', 'Custom'), comp('dev-lgpl', 'LGPL-3.0-only')];
    const result = checkComponents(prod, all, policy);
    expect(result.violations.map((v) => v.ref).sort()).toEqual([
      'lib-mpl@1.0.0',
      'lib-unknown@1.0.0',
    ]);
    expect(result.warnings.map((v) => v.ref).sort()).toEqual([
      'dev-lgpl@1.0.0',
      'dev-unknown@1.0.0',
    ]);
  });

  it('honors a recorded package exception, but never for forbidden licenses', () => {
    const withException = parsePolicy({
      ...policy,
      packageExceptions: [
        { name: 'lib-mpl', reason: 'reviewed', approvedBy: 'Kisub Kim', approvedOn: '2026-10-23' },
        { name: 'lib-gpl', reason: 'nope', approvedBy: 'Kisub Kim', approvedOn: '2026-10-23' },
      ],
    });
    const prod = [comp('lib-mpl', 'MPL-2.0'), comp('lib-gpl', 'GPL-3.0-only')];
    const result = checkComponents(prod, prod, withException);
    expect(result.violations.map((v) => v.ref)).toEqual(['lib-gpl@1.0.0']);
    expect(result.warnings[0]?.exception).toContain('Kisub Kim');
  });

  it('skips first-party packages', () => {
    const prod = [comp('@blackbear/core', undefined, '0.1.0')];
    expect(checkComponents(prod, prod, policy).checked).toBe(0);
  });
});

describe('checkFirstParty', () => {
  it('requires private and UNLICENSED for every workspace package', () => {
    expect(
      checkFirstParty(
        [
          { name: '@blackbear/core', license: 'UNLICENSED', private: true },
          { name: '@blackbear/leak', license: 'MIT', private: false },
        ],
        policy,
      ),
    ).toHaveLength(2);
  });
});

describe('runLicenseCheck (CLI)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bb-license-'));
  const run = (prod: Component[], all: Component[]): { code: number; out: string; err: string } => {
    const prodPath = join(dir, `prod-${Math.random()}.json`);
    const allPath = join(dir, `all-${Math.random()}.json`);
    writeFileSync(prodPath, JSON.stringify(cdx(prod)));
    writeFileSync(allPath, JSON.stringify(cdx(all)));
    let out = '';
    let err = '';
    const code = runLicenseCheck(
      { root: ROOT, prodSbom: prodPath, allSbom: allPath },
      { out: (t) => (out += t), err: (t) => (err += t) },
    );
    return { code, out, err };
  };

  it('passes a clean SBOM', () => {
    const prod = [comp('ink', 'MIT'), comp('@scope/pkg', '(MIT OR CC0-1.0)')];
    const r = run(prod, prod);
    expect(r.code).toBe(0);
    expect(r.out).toContain('결과: 통과');
  });

  it('exits 1 when a GPL package is injected', () => {
    const prod = [comp('ink', 'MIT'), comp('evil-gpl', 'GPL-3.0-or-later')];
    const r = run(prod, prod);
    expect(r.code).toBe(1);
    expect(r.err).toContain('evil-gpl@1.0.0');
    expect(r.out).toContain('결과: 실패');
  });

  it('exits 2 on a broken SBOM', () => {
    const path = join(dir, 'broken.json');
    writeFileSync(path, '{"nope": true}');
    expect(
      runLicenseCheck(
        { root: ROOT, prodSbom: path, allSbom: path },
        { out: () => 0, err: () => 0 },
      ),
    ).toBe(2);
  });

  it('reads scoped names from bom-ref', () => {
    expect(componentsFromCycloneDx(cdx([comp('@a/b', 'MIT')]))[0]).toMatchObject({
      name: '@a/b',
      license: 'MIT',
    });
  });
});

describe('notices', () => {
  it('flattens npm ls output, de-duplicates and skips first-party and missing packages', () => {
    const tree = {
      dependencies: {
        '@blackbear/cli': {
          version: '0.1.0',
          path: '/x/cli',
          dependencies: {
            ink: {
              version: '6.0.0',
              license: 'MIT',
              path: '/x/ink',
              dependencies: { chalk: { version: '5.0.0', path: '/x/chalk' } },
            },
            chalk: { version: '5.0.0', path: '/x/chalk' },
            'optional-missing': { required: '^1' },
          },
        },
      },
    };
    expect(flattenNpmLs(tree, '@blackbear/').map((p) => `${p.name}@${p.version}`)).toEqual([
      'chalk@5.0.0',
      'ink@6.0.0',
    ]);
  });

  it('copies license files and falls back to repository overrides', () => {
    const base = mkdtempSync(join(tmpdir(), 'bb-notices-'));
    mkdirSync(join(base, 'withfile'));
    writeFileSync(join(base, 'withfile', 'LICENSE.md'), 'MIT\nCopyright (c) Someone');
    mkdirSync(join(base, 'nofile'));
    mkdirSync(join(base, 'overrides'));
    writeFileSync(join(base, 'overrides', 'nofile.txt'), '# provenance\nMIT\nCopyright (c) Meta');
    mkdirSync(join(base, 'bare'));
    const { text, missing } = buildNotices(
      [
        { name: 'withfile', version: '1', license: 'MIT', path: join(base, 'withfile') },
        { name: 'nofile', version: '1', license: 'MIT', path: join(base, 'nofile') },
        { name: 'bare', version: '1', license: 'MIT', path: join(base, 'bare') },
      ],
      'HEADER',
      join(base, 'overrides'),
    );
    expect(text).toContain('Copyright (c) Someone');
    expect(text).toContain('Copyright (c) Meta');
    expect(text).not.toContain('provenance');
    expect(missing).toEqual(['bare@1']);
  });

  it('keeps the repository override for yoga-layout in place', () => {
    const text = readFileSync(
      join(ROOT, 'tools/compliance/notice-overrides/yoga-layout.txt'),
      'utf8',
    );
    expect(text).toContain('Meta Platforms');
  });
});
