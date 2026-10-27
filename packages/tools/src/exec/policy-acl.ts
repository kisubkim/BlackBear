// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { execFileSync } from 'node:child_process';
import { dirname } from 'node:path';
import type { PolicyTrust } from '@blackbear/policy';

/**
 * Windows check that only administrators can change the admin policy
 * (ADR 0012): the owner and every allow rule that grants a write right on the
 * file or its folder must belong to SYSTEM, Administrators or TrustedInstaller.
 * The ACLs are read with PowerShell `Get-Acl` as SIDs (names are localized).
 * The script is fixed text; the paths go in through an environment variable.
 */

const TRUSTED = new Set([
  'S-1-5-18', // SYSTEM
  'S-1-5-32-544', // Administrators
  'S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464', // TrustedInstaller
  'S-1-3-0', // CREATOR OWNER (applies to new children; the owner is checked separately)
]);

/** Rights that let someone change a file: write/append data, attributes, delete, permissions, owner, generic write/all. */
const FILE_WRITE = 0x2 | 0x4 | 0x10 | 0x100 | 0x10000 | 0x40000 | 0x80000 | 0x10000000 | 0x40000000;
/** For a folder also: delete children (replace the policy file). */
const DIR_WRITE = FILE_WRITE | 0x40;

export interface AclEntry {
  path: string;
  isDirectory: boolean;
  owner: string;
  rules: { sid: string; rights: number; allow: boolean; inheritOnly: boolean }[];
}

/** Judges ACLs read from the files and their folders. */
export function aclTrust(entries: readonly AclEntry[]): PolicyTrust {
  const reasons: string[] = [];
  for (const e of entries) {
    if (!TRUSTED.has(e.owner)) reasons.push(`${e.path}: 소유자가 관리자가 아님(${e.owner})`);
    const mask = e.isDirectory ? DIR_WRITE : FILE_WRITE;
    for (const r of e.rules) {
      if (!r.allow || r.inheritOnly || TRUSTED.has(r.sid)) continue;
      if ((r.rights & mask) !== 0) {
        reasons.push(`${e.path}: ${r.sid}에 쓰기 권한(0x${r.rights.toString(16)})`);
      }
    }
  }
  return { level: reasons.length === 0 ? 'managed' : 'unmanaged', reasons };
}

const SCRIPT = [
  '$out = @()',
  "foreach ($p in $env:BB_ACL_PATHS.Split('|')) {",
  '  $a = Get-Acl -LiteralPath $p',
  '  $sid = [System.Security.Principal.SecurityIdentifier]',
  '  $rules = @($a.GetAccessRules($true, $true, $sid) | ForEach-Object {',
  "    @{ sid = $_.IdentityReference.Value; rights = [int64]$_.FileSystemRights; allow = ($_.AccessControlType -eq 'Allow'); inheritOnly = (([int]$_.PropagationFlags -band 2) -ne 0) }",
  '  })',
  '  $out += @{ path = $p; isDirectory = (Test-Path -LiteralPath $p -PathType Container); owner = $a.GetOwner($sid).Value; rules = $rules }',
  '}',
  'ConvertTo-Json -InputObject @($out) -Depth 4 -Compress',
].join('; ');

/** Reads the ACLs of the policy files and their folders (Windows). */
export function windowsPolicyTrust(paths: readonly string[]): PolicyTrust {
  const targets = [...new Set(paths.flatMap((p) => [p, dirname(p)]))];
  try {
    const out = execFileSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', SCRIPT],
      {
        env: { ...process.env, BB_ACL_PATHS: targets.join('|') },
        encoding: 'utf8',
        timeout: 15_000,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'ignore'],
      },
    );
    const entries = JSON.parse(out) as AclEntry[];
    return aclTrust(
      entries.map((e) => ({ ...e, rules: Array.isArray(e.rules) ? e.rules : [e.rules] })),
    );
  } catch {
    return { level: 'unchecked', reasons: ['정책 파일 권한(ACL)을 읽지 못했습니다'] };
  }
}
