// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

// Types for check-server.mjs (used by its tests).
export function checkMirror(
  base: string,
  options?: { hash?: boolean },
): Promise<{ ok: boolean; lines: string[] }>;
export function checkPolicy(url: string, now?: Date): Promise<{ ok: boolean; lines: string[] }>;
