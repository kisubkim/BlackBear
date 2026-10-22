// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { checkComponents, checkFirstParty } from './check.js';
import type { FirstPartyPackage, Finding } from './check.js';
import { loadPolicy } from './policy.js';
import { componentsFromCycloneDx, generateSbom } from './sbom.js';

export interface Output {
  out: (text: string) => void;
  err: (text: string) => void;
}

export interface LicenseCheckOptions {
  root: string;
  /** Pre-generated CycloneDX files (used by tests); otherwise `npm sbom` runs. */
  prodSbom?: string;
  allSbom?: string;
  policyPath?: string;
}

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, 'utf8')) as unknown;
}

function workspacePackages(root: string): FirstPartyPackage[] {
  const rootPkg = readJson(join(root, 'package.json')) as {
    workspaces?: string[];
  } & FirstPartyPackage;
  const result: FirstPartyPackage[] = [rootPkg];
  for (const ws of rootPkg.workspaces ?? []) {
    // Supports exact paths and a single trailing `/*`.
    const dirs = ws.endsWith('/*')
      ? readdirSync(join(root, ws.slice(0, -2)), { withFileTypes: true })
          .filter((d) => d.isDirectory())
          .map((d) => join(ws.slice(0, -2), d.name))
      : [ws];
    for (const dir of dirs) {
      const path = join(root, dir, 'package.json');
      if (existsSync(path)) result.push(readJson(path) as FirstPartyPackage);
    }
  }
  return result;
}

function line(f: Finding): string {
  const ex = f.exception ? ` [예외 승인: ${f.exception}]` : '';
  return `  - ${f.ref} (${f.scope}) ${f.license} → ${f.verdict}${ex}`;
}

/** Returns the process exit code: 0 pass, 1 violations, 2 tool error. */
export function runLicenseCheck(options: LicenseCheckOptions, output: Output): number {
  const root = resolve(options.root);
  try {
    const policy = loadPolicy(options.policyPath ?? join(root, 'license-policy.json'));
    const prodDoc = options.prodSbom ? readJson(options.prodSbom) : generateSbom(root, true);
    const allDoc = options.allSbom ? readJson(options.allSbom) : generateSbom(root, false);
    const result = checkComponents(
      componentsFromCycloneDx(prodDoc),
      componentsFromCycloneDx(allDoc),
      policy,
    );
    const firstParty = options.prodSbom ? [] : checkFirstParty(workspacePackages(root), policy);

    const c = result.counts;
    output.out(
      `라이선스 검사: 외부 패키지 ${result.checked}개 - 허용 ${c.allowed}, 검토 완료 ${c.reviewed}, ` +
        `검토 필요 ${c['review-required']}, 불명 ${c.unknown}, 금지 ${c.forbidden}\n`,
    );
    if (result.warnings.length > 0) {
      output.out(`경고 ${result.warnings.length}건 (배포물에 포함되지 않거나 예외 승인됨):\n`);
      output.out(`${result.warnings.map(line).join('\n')}\n`);
    }
    if (firstParty.length > 0) {
      output.err(
        `자체 패키지 문제 ${firstParty.length}건:\n${firstParty.map((p) => `  - ${p}`).join('\n')}\n`,
      );
    }
    if (result.violations.length > 0) {
      output.err(
        `위반 ${result.violations.length}건:\n${result.violations.map(line).join('\n')}\n`,
      );
      output.err(
        'docs/LICENSING_STRATEGY.md §4에 따라 의존성을 바꾸거나 license-policy.json에 검토 기록을 추가하세요.\n',
      );
    }
    const failed = result.violations.length > 0 || firstParty.length > 0;
    output.out(failed ? '결과: 실패\n' : '결과: 통과\n');
    return failed ? 1 : 0;
  } catch (err) {
    output.err(`라이선스 검사 도구 오류: ${err instanceof Error ? err.message : String(err)}\n`);
    return 2;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const { values } = parseArgs({
    options: {
      root: { type: 'string' },
      'prod-sbom': { type: 'string' },
      'all-sbom': { type: 'string' },
      policy: { type: 'string' },
    },
  });
  process.exitCode = runLicenseCheck(
    {
      root: values.root ?? process.cwd(),
      ...(values['prod-sbom'] ? { prodSbom: values['prod-sbom'] } : {}),
      ...(values['all-sbom'] ? { allSbom: values['all-sbom'] } : {}),
      ...(values.policy ? { policyPath: values.policy } : {}),
    },
    { out: (t) => process.stdout.write(t), err: (t) => process.stderr.write(t) },
  );
}
