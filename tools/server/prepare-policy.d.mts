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
  /** The users' starting config.json; default: one next to the policy (ADR 0027). */
  config?: string;
  /** Company skills folder; default: skills next to the policy (ADR 0029). */
  skills?: string;
  /** Update mirror URL for policy-signing.json; "none" = no update checks; default: <base>/mirror (ADR 0028). */
  mirror?: string;
  /** Local mirror folder whose release list is signed with the same key (auto updates, ADR 0028). */
  mirrorFolder?: string;
  /** Where the release-signing key location is remembered (default: the kit's state folder). */
  releaseState?: string;
  /** Fetch used to read the mirror lists (tests). */
  fetchMirror?: typeof fetch;
  now?: Date;
  lookup?: (url: string) => Promise<{ version: number | null; note: string | null }>;
}): Promise<string[]>;

export function mirrorUrl(policyUrl: string, explicit?: string): string | null;
export const RELEASE_SIGNING_STATE: string;
export function writeReleaseSigning(
  path: string,
  value: { keys: string; kid: string; days: number },
): void;
export function readReleaseSigning(
  path?: string,
): { keys: string; kid?: string; days?: number } | null;
export function hasMirror(folder: string): boolean;
export function signReleaseList(options: {
  folder: string;
  keysDir: string;
  kid?: string;
  expires: string;
  bb: BlackbearProgram;
}): { kid: string; expires: string };
export const RELEASE_FILE: string;
export function mirrorLists(
  mirror: string,
  fetchImpl?: typeof fetch,
): Promise<{ ok: true; latest: string; sums: string } | { ok: false; reason: string }>;
