// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

export interface InstalledPackage {
  name: string;
  version: string;
  license: string | undefined;
  path: string;
}

interface NpmLsNode {
  version?: string;
  license?: unknown;
  path?: string;
  dependencies?: Record<string, NpmLsNode>;
}

const NOTICE_FILE = /^(licen[cs]e|copying|notice)([.-].*)?$/i;

/** Flattens `npm ls --json --long` output, skipping first-party packages and uninstalled entries. */
export function flattenNpmLs(tree: unknown, firstPartyScope: string): InstalledPackage[] {
  const byRef = new Map<string, InstalledPackage>();
  const walk = (deps: Record<string, NpmLsNode> | undefined): void => {
    for (const [name, node] of Object.entries(deps ?? {})) {
      if (!node.version || !node.path) continue; // missing optional dependency
      if (!name.startsWith(firstPartyScope)) {
        const ref = `${name}@${node.version}`;
        if (!byRef.has(ref)) {
          const license = typeof node.license === 'string' ? node.license : undefined;
          byRef.set(ref, { name, version: node.version, license, path: node.path });
        }
      }
      walk(node.dependencies);
    }
  };
  walk((tree as NpmLsNode | null)?.dependencies);
  return [...byRef.values()].sort((a, b) =>
    `${a.name}@${a.version}`.localeCompare(`${b.name}@${b.version}`),
  );
}

export function noticeFiles(dir: string): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isFile() && NOTICE_FILE.test(e.name))
      .map((e) => e.name)
      .sort();
  } catch {
    return [];
  }
}

export interface NoticesResult {
  text: string;
  /** Packages without any license/notice file (their license text must be added manually). */
  missing: string[];
}

/**
 * Notice text kept in the repository for packages that ship no license file:
 * `<overridesDir>/<name>.txt` (scoped names use `__` for `/`). Lines starting
 * with `#` are provenance comments and are not copied.
 */
export function overrideNotice(overridesDir: string | undefined, name: string): string | undefined {
  if (overridesDir === undefined) return undefined;
  const path = join(overridesDir, `${name.replace('/', '__')}.txt`);
  if (!existsSync(path)) return undefined;
  return readFileSync(path, 'utf8')
    .replace(/\r\n/g, '\n')
    .split('\n')
    .filter((l) => !l.startsWith('#'))
    .join('\n')
    .trim();
}

export function buildNotices(
  packages: readonly InstalledPackage[],
  header: string,
  overridesDir?: string,
): NoticesResult {
  const sections: string[] = [header];
  const missing: string[] = [];
  for (const p of packages) {
    const files = noticeFiles(p.path);
    sections.push(
      `${'='.repeat(78)}\n${p.name}@${p.version}\nLicense: ${p.license ?? '(not declared)'}\n${'='.repeat(78)}`,
    );
    const override = files.length === 0 ? overrideNotice(overridesDir, p.name) : undefined;
    if (override !== undefined) {
      sections.push(`--- (저장소 보충 문구: tools/compliance/notice-overrides) ---\n${override}`);
      continue;
    }
    if (files.length === 0) {
      missing.push(`${p.name}@${p.version}`);
      sections.push(
        '(이 패키지에는 라이선스 파일이 없습니다. 선언된 라이선스의 표준 문구를 적용합니다.)',
      );
      continue;
    }
    for (const file of files) {
      sections.push(
        `--- ${file} ---\n${readFileSync(join(p.path, file), 'utf8').replace(/\r\n/g, '\n').trimEnd()}`,
      );
    }
  }
  return { text: `${sections.join('\n\n')}\n`, missing };
}

function npmLs(root: string): unknown {
  const args = ['ls', '--omit=dev', '--all', '--json', '--long'];
  const npmCli = process.env['npm_execpath'];
  const options = { cwd: root, encoding: 'utf8' as const, maxBuffer: 64 * 1024 * 1024 };
  const out =
    npmCli && npmCli.endsWith('.js')
      ? execFileSync(process.execPath, [npmCli, ...args], options)
      : execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', args, {
          ...options,
          shell: process.platform === 'win32',
        });
  return JSON.parse(out) as unknown;
}

const HEADER = `Blackbear - THIRD PARTY NOTICES

Blackbear는 아래 타사 소프트웨어를 포함합니다. 각 구성 요소는 해당 라이선스를 따르며,
저작권 고지와 라이선스 원문을 아래에 보존합니다. 이 파일은 tools/compliance가 생성합니다.
(Blackbear 원저작물의 권리 고지는 COPYRIGHT 파일을 보십시오.)`;

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const { values } = parseArgs({
    options: { root: { type: 'string' }, out: { type: 'string' }, strict: { type: 'boolean' } },
  });
  const root = resolve(values.root ?? process.cwd());
  const outPath = resolve(root, values.out ?? 'THIRD_PARTY_NOTICES.txt');
  const packages = flattenNpmLs(npmLs(root), '@blackbear/');
  const overrides = join(root, 'tools', 'compliance', 'notice-overrides');
  const { text, missing } = buildNotices(packages, HEADER, overrides);
  writeFileSync(outPath, text, 'utf8');
  process.stdout.write(`고지 파일 생성: ${outPath} (패키지 ${packages.length}개)\n`);
  if (missing.length > 0) {
    process.stderr.write(`라이선스 파일 없음 ${missing.length}건: ${missing.join(', ')}\n`);
    if (values.strict) process.exitCode = 1;
  }
}
