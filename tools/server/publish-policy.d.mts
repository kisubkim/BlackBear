// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

// Types for publish-policy.mjs (used by its tests).
export interface SignedPolicy {
  raw: { protected: string; payload: string; signature: string };
  kid: string;
  version: number;
  expiresAt: Date;
}
export function readSigned(text: string): SignedPolicy;
export function signatureMatches(signed: SignedPolicy, signingText: string): boolean;
export function publish(options: {
  source: string;
  folder: string;
  signing?: string;
  /** The users' starting config.json, published next to the policy (ADR 0027). */
  config?: string;
  /** Company skills (skills.zip), published next to the policy (ADR 0029). */
  skills?: string;
  /** Signed release list made on the admin PC, placed in the mirror folder (ADR 0028). */
  release?: string;
  /** Mirror folder for release.json; default <folder>/../mirror. */
  mirrorFolder?: string;
  force?: boolean;
  now?: Date;
}): string[];
