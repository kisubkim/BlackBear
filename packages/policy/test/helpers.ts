// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { UserConfigSchema, parseAdminPolicy, resolvePolicy } from '@blackbear/policy';
import type { AdminPolicy, EffectivePolicy } from '@blackbear/policy';

/** Parses an admin policy object of any version, throwing on schema errors. */
export function adminFrom(admin: unknown): { policy: AdminPolicy; version: 1 | 2 | 3 } {
  const parsed = parseAdminPolicy(admin);
  if (!parsed.success) throw new Error(JSON.stringify(parsed.error.issues));
  return { policy: parsed.data, version: parsed.sourceVersion };
}

/** `platform` decides which isolations can run (ADR 0006); defaults to this machine's. */
export function policyFrom(
  admin: unknown,
  user: unknown = {},
  platform?: NodeJS.Platform,
): EffectivePolicy {
  const parsed = admin === null ? null : adminFrom(admin);
  return resolvePolicy({
    admin: {
      source: parsed
        ? { status: 'loaded', path: 'admin.json', schemaVersion: parsed.version }
        : { status: 'absent', path: 'admin.json' },
      policy: parsed?.policy ?? null,
    },
    user: { source: { status: 'loaded', path: 'user.json' }, config: UserConfigSchema.parse(user) },
    ...(platform === undefined ? {} : { platform }),
  });
}
