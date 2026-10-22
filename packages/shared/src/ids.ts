// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { randomBytes } from 'node:crypto';

/** Short random operation ID used to correlate log records, e.g. `turn_9f2c41a07b3e5d18`. */
export function newOperationId(prefix = 'op'): string {
  return `${prefix}_${randomBytes(8).toString('hex')}`;
}
