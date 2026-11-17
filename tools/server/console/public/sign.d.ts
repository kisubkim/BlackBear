// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

// Types for sign.js (used by the tests, which run it with Node's Web Crypto).
export function importPrivateKey(pem: string): Promise<{ key: CryptoKey; publicKey: string }>;
export function matchKey(
  signing: { keys?: { kid: string; publicKey: string }[] } | null,
  publicKey: string,
): string | null;
export function signPolicy(
  policy: unknown,
  options: { key: CryptoKey; kid: string; version: number; expires: string; now?: Date },
): Promise<{ protected: string; payload: string; signature: string }>;
