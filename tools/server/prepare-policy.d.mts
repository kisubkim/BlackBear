// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

// Types for prepare-policy.mjs (used by its tests).
export interface BlackbearProgram {
  node: string;
  mjs: string;
}
export function findBlackbear(explicit?: string, env?: NodeJS.ProcessEnv): BlackbearProgram;
export function pickKey(
  keysDir: string,
  signing: { keys: { kid: string }[] },
  kid?: string,
): { kid: string; pem: string };
export function serverVersion(
  url: string,
): Promise<{ version: number | null; note: string | null }>;
export function daysLater(now: Date, days: number): string;
export function prepare(options: {
  policy: string;
  keys: string;
  url: string;
  out: string;
  version?: number;
  expires?: string;
  days?: number;
  refreshMinutes?: number;
  kid?: string;
  bb: BlackbearProgram;
  publishTo?: string;
  now?: Date;
  lookup?: (url: string) => Promise<{ version: number | null; note: string | null }>;
}): Promise<string[]>;
