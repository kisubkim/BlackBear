// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { execFileSync } from 'node:child_process';

export interface Component {
  /** `name@version`, unique per installed package. */
  ref: string;
  name: string;
  version: string;
  /** SPDX expression as reported; undefined when the package declares none. */
  license: string | undefined;
}

interface CdxLicense {
  license?: { id?: string; name?: string };
  expression?: string;
}

interface CdxComponent {
  'bom-ref'?: string;
  name?: string;
  group?: string;
  version?: string;
  purl?: string;
  licenses?: CdxLicense[];
}

function licenseOf(licenses: CdxLicense[] | undefined): string | undefined {
  if (!licenses || licenses.length === 0) return undefined;
  const parts = licenses
    .map((l) => l.expression ?? l.license?.id ?? l.license?.name)
    .filter((p): p is string => typeof p === 'string' && p.trim() !== '');
  if (parts.length === 0) return undefined;
  // Several entries in one component mean all of them apply.
  return parts.length === 1 ? parts[0] : parts.map((p) => `(${p})`).join(' AND ');
}

function nameOf(c: CdxComponent): string {
  // npm puts scoped names into the purl (`pkg:npm/%40scope/name@1.0.0`) and bom-ref (`@scope/name@1.0.0`).
  const ref = c['bom-ref'];
  if (ref && ref.lastIndexOf('@') > 0) return ref.slice(0, ref.lastIndexOf('@'));
  return c.group ? `${c.group}/${c.name ?? ''}` : (c.name ?? '');
}

/** Extracts components from a CycloneDX JSON document produced by `npm sbom`. */
export function componentsFromCycloneDx(doc: unknown): Component[] {
  const list = (doc as { components?: unknown } | null)?.components;
  if (!Array.isArray(list))
    throw new Error('SBOM: components array missing (CycloneDX JSON expected)');
  return (list as CdxComponent[]).map((c) => {
    const name = nameOf(c);
    const version = c.version ?? '';
    return { ref: `${name}@${version}`, name, version, license: licenseOf(c.licenses) };
  });
}

/**
 * Runs `npm sbom`. When invoked through an npm script, `npm_execpath` points at
 * npm's own CLI, which avoids shell resolution of `npm.cmd` on Windows.
 */
export function generateSbom(cwd: string, omitDev: boolean): unknown {
  const args = ['sbom', '--sbom-format', 'cyclonedx', ...(omitDev ? ['--omit', 'dev'] : [])];
  const npmCli = process.env['npm_execpath'];
  const options = { cwd, encoding: 'utf8' as const, maxBuffer: 64 * 1024 * 1024 };
  const out =
    npmCli && npmCli.endsWith('.js')
      ? execFileSync(process.execPath, [npmCli, ...args], options)
      : execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', args, {
          ...options,
          shell: process.platform === 'win32',
        });
  return JSON.parse(out) as unknown;
}
