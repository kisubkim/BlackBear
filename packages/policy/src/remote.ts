// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import type { SigningConfig } from './signing.js';

/**
 * Remote policy server: interface only (ADR 0012, not implemented).
 *
 * A future source would fetch the signed policy (the same flattened JWS as the
 * file) from a company server and cache it locally. The rules stay those of
 * the file: the keys are pinned locally (never taken from the server), the
 * signature, expiry and version floor are checked the same way, and when the
 * server cannot be reached the last verified copy is used until it expires;
 * after that, default deny. Nothing in Blackbear calls this yet.
 */
export interface RemotePolicySource {
  /** Where the policy comes from, for display and audit (no credentials). */
  readonly label: string;
  /**
   * The signed policy as served, or null when the server has none for this
   * PC. Network errors are thrown; the caller falls back to the cached copy.
   */
  fetchSigned(signal: AbortSignal): Promise<unknown>;
}

export interface RemotePolicyOptions {
  /** Keys pinned on the PC; a server never supplies its own keys. */
  signing: SigningConfig;
  /** Where the last verified policy is kept for offline use. */
  cachePath: string;
}
