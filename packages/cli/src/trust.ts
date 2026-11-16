// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import tls from 'node:tls';

/** Set to "0" to trust only the certificates that ship with Node.js. */
export const SYSTEM_CA_ENV = 'BLACKBEAR_SYSTEM_CA';

type TlsWithCa = typeof tls & {
  getCACertificates?: (type: 'default' | 'system' | 'bundled' | 'extra') => string[];
  setDefaultCACertificates?: (certs: string[]) => void;
};

/**
 * Trusts the operating system's certificate store as well as Node.js's own
 * list (docs/SERVER_OPERATIONS.md §인증서). Company servers (LLM endpoints,
 * the policy server, the update mirror) usually carry certificates from an
 * internal CA that IT puts in the Windows store or /etc/ssl, but not in the
 * list built into Node.js. Done in the program rather than with
 * `--use-system-ca`, so every way of starting Blackbear (launcher, VS Code,
 * `node blackbear.mjs`) behaves the same. Returns how many certificates are
 * trusted, or null when this Node.js cannot do it or it is turned off.
 */
export function trustSystemCertificates(
  env: NodeJS.ProcessEnv = process.env,
  api: TlsWithCa = tls,
): number | null {
  if (env[SYSTEM_CA_ENV] === '0') return null;
  if (
    typeof api.getCACertificates !== 'function' ||
    typeof api.setDefaultCACertificates !== 'function'
  ) {
    return null;
  }
  try {
    // "default" already holds the bundled list and NODE_EXTRA_CA_CERTS.
    const all = [
      ...new Set([...api.getCACertificates('default'), ...api.getCACertificates('system')]),
    ];
    api.setDefaultCACertificates(all);
    return all.length;
  } catch {
    // An unreadable system store leaves Node.js's own list in place.
    return null;
  }
}
