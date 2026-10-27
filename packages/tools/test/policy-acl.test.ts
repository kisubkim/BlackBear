// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { describe, expect, it } from 'vitest';
import { aclTrust } from '@blackbear/tools';
import type { AclEntry } from '@blackbear/tools';

const SYSTEM = 'S-1-5-18';
const ADMINS = 'S-1-5-32-544';
const USERS = 'S-1-5-32-545';
const AUTHENTICATED = 'S-1-5-11';
const READ_EXECUTE = 0x1200a9;
const MODIFY = 0x1301bf;

const file = (rules: AclEntry['rules'], owner = ADMINS): AclEntry => ({
  path: 'C:\\ProgramData\\Blackbear\\policy.json',
  isDirectory: false,
  owner,
  rules,
});
const folder = (rules: AclEntry['rules']): AclEntry => ({
  path: 'C:\\ProgramData\\Blackbear',
  isDirectory: true,
  owner: SYSTEM,
  rules,
});
const allow = (sid: string, rights: number, inheritOnly = false) => ({
  sid,
  rights,
  allow: true,
  inheritOnly,
});

describe('Windows policy ACL check (ADR 0012)', () => {
  it('trusts a policy only administrators can change', () => {
    const t = aclTrust([
      file([allow(SYSTEM, 0x1f01ff), allow(ADMINS, 0x1f01ff), allow(USERS, READ_EXECUTE)]),
      folder([allow(SYSTEM, 0x1f01ff), allow(ADMINS, 0x1f01ff), allow(USERS, READ_EXECUTE)]),
    ]);
    expect(t).toEqual({ level: 'managed', reasons: [] });
  });

  it('detects a writable policy location: user write rights or a user owner', () => {
    // The default %ProgramData% rule lets users create files and folders.
    const t = aclTrust([
      file([allow(ADMINS, 0x1f01ff), allow(AUTHENTICATED, MODIFY)]),
      folder([allow(ADMINS, 0x1f01ff), allow(USERS, 0x6)]),
    ]);
    expect(t.level).toBe('unmanaged');
    expect(t.reasons).toHaveLength(2);
    expect(aclTrust([file([], 'S-1-5-21-1-2-3-1001')]).reasons[0]).toContain('소유자');
    // Delete-children on the folder lets a user replace the file.
    expect(aclTrust([folder([allow(USERS, 0x40)])]).level).toBe('unmanaged');
  });

  it('ignores deny rules and rules that only apply to new children', () => {
    const t = aclTrust([
      folder([
        allow(ADMINS, 0x1f01ff),
        { sid: USERS, rights: MODIFY, allow: false, inheritOnly: false },
        allow(USERS, MODIFY, true),
      ]),
    ]);
    expect(t.level).toBe('managed');
  });
});
