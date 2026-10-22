// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { AdminPolicySchema, UserConfigSchema, resolvePolicy } from '@blackbear/policy';
import type { EffectivePolicy } from '@blackbear/policy';

export function policyFrom(admin: unknown, user: unknown = {}): EffectivePolicy {
  return resolvePolicy({
    admin: {
      source: { status: admin === null ? 'absent' : 'loaded', path: 'admin.json' },
      policy: admin === null ? null : AdminPolicySchema.parse(admin),
    },
    user: { source: { status: 'loaded', path: 'user.json' }, config: UserConfigSchema.parse(user) },
  });
}
