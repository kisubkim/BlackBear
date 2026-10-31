// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { adminPolicyLocation } from './loader.js';
import type { AdminPolicyLoadOptions } from './loader.js';
import {
  SIGNATURE_FAILURE_TEXT,
  SIGNING_FILE,
  signingConfigSchema,
  verifySignedPolicy,
} from './signing.js';
import type { SignatureFailure, SigningConfig } from './signing.js';

/**
 * Policy server (ADR 0016). The address and the keys are in `policy-signing.json`
 * in the admin policy folder; the server only serves the same signed file that
 * `blackbear policy sign` writes. A response is kept (in `cachePath`) only after
 * it passed the signature, expiry and rollback checks, so a broken or hostile
 * server can never widen anything: at worst the last good copy stays in use
 * until it expires, then the policy folder's file does.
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

const MAX_POLICY_BYTES = 1024 * 1024;
/** How long a start waits for the server (the person's choice: a short wait, then go on). */
export const REMOTE_WAIT_MS = 3_000;

export type RemoteFetchFailure =
  | 'not_configured'
  | 'unreachable'
  | 'http_error'
  | 'redirect'
  | 'too_large'
  | 'not_json'
  | 'not_found'
  | SignatureFailure;

export const REMOTE_FAILURE_TEXT: Record<RemoteFetchFailure, string> = {
  ...SIGNATURE_FAILURE_TEXT,
  not_configured: `정책 서버가 정해져 있지 않습니다(${SIGNING_FILE}의 remote)`,
  unreachable: '정책 서버에 연결하지 못했습니다(시간 초과 또는 연결 실패)',
  http_error: '정책 서버가 오류로 응답했습니다',
  redirect: '정책 서버가 다른 주소로 보내려 해서 따르지 않았습니다',
  too_large: '정책 서버의 응답이 너무 큽니다',
  not_json: '정책 서버의 응답이 JSON이 아닙니다',
  not_found: '정책 서버에 이 PC의 정책이 없습니다',
};

export type RemoteFetchResult =
  | { ok: true; policyVersion: number; kid: string; changed: boolean }
  | { ok: false; reason: RemoteFetchFailure; status?: number };

interface CacheFile {
  /** Last time the server was asked, successful or not. */
  attemptedAt?: string;
  /** Last time a verified policy came back. */
  fetchedAt?: string;
  signed?: unknown;
}

function readCache(path: string): CacheFile {
  if (!existsSync(path)) return {};
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8')) as unknown;
    return typeof raw === 'object' && raw !== null ? (raw as CacheFile) : {};
  } catch {
    return {};
  }
}

function writeCache(path: string, cache: CacheFile): void {
  try {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${JSON.stringify(cache, null, 2)}\n`, { mode: 0o600 });
  } catch {
    // The copy only matters when the server cannot be reached later.
  }
}

/** The pinned signing file next to the admin policy, when it names a policy server. */
export function remotePolicyConfig(
  options: Pick<AdminPolicyLoadOptions, 'env' | 'systemPath'> = {},
): SigningConfig | null {
  const signingPath = join(dirname(adminPolicyLocation(options).path), SIGNING_FILE);
  if (!existsSync(signingPath)) return null;
  try {
    const parsed = signingConfigSchema.safeParse(
      JSON.parse(readFileSync(signingPath, 'utf8').replace(/^\uFEFF/, '')),
    );
    return parsed.success && parsed.data.remote ? parsed.data : null;
  } catch {
    return null;
  }
}

/** When the server was last asked and last answered with a good policy. */
export function remotePolicyTimes(cachePath: string): { attemptedAt?: string; fetchedAt?: string } {
  const { attemptedAt, fetchedAt } = readCache(cachePath);
  return {
    ...(typeof attemptedAt === 'string' ? { attemptedAt } : {}),
    ...(typeof fetchedAt === 'string' ? { fetchedAt } : {}),
  };
}

/** True when the last attempt is older than `refreshMinutes` (or there was none). */
export function remotePolicyDue(
  config: SigningConfig,
  cachePath: string,
  now = new Date(),
): boolean {
  if (!config.remote) return false;
  const last = Date.parse(remotePolicyTimes(cachePath).attemptedAt ?? '');
  return Number.isNaN(last) || now.getTime() - last >= config.remote.refreshMinutes * 60_000;
}

/** HTTP(S) source for a URL: no redirects, at most 1MB, JSON. */
export function httpPolicySource(url: string, fetchImpl: typeof fetch = fetch): RemotePolicySource {
  return {
    label: new URL(url).host,
    async fetchSigned(signal) {
      const response = await fetchImpl(url, {
        redirect: 'manual',
        signal,
        headers: { accept: 'application/json' },
      });
      if (response.status >= 300 && response.status < 400) throw new RemoteError('redirect');
      if (response.status === 404) return null;
      if (!response.ok) throw new RemoteError('http_error', response.status);
      const declared = Number(response.headers.get('content-length') ?? '0');
      if (declared > MAX_POLICY_BYTES) throw new RemoteError('too_large');
      const text = await response.text();
      if (Buffer.byteLength(text) > MAX_POLICY_BYTES) throw new RemoteError('too_large');
      try {
        return JSON.parse(text.replace(/^\uFEFF/, '')) as unknown;
      } catch {
        throw new RemoteError('not_json');
      }
    },
  };
}

class RemoteError extends Error {
  constructor(
    readonly reason: RemoteFetchFailure,
    readonly status?: number,
  ) {
    super(reason);
  }
}

/**
 * Asks the policy server once and keeps the answer if it verifies. `seen` is
 * the highest version per key seen on this PC (rollback protection, ADR 0012).
 */
export async function fetchRemotePolicy(options: {
  config: SigningConfig;
  cachePath: string;
  seen?: Readonly<Record<string, number>>;
  source?: RemotePolicySource;
  fetch?: typeof fetch;
  timeoutMs?: number;
  now?: Date;
}): Promise<RemoteFetchResult> {
  const { config, cachePath } = options;
  if (!config.remote) return { ok: false, reason: 'not_configured' };
  const now = options.now ?? new Date();
  const cache = readCache(cachePath);
  const attempted: CacheFile = { ...cache, attemptedAt: now.toISOString() };
  const source = options.source ?? httpPolicySource(config.remote.url, options.fetch);
  let raw: unknown;
  try {
    raw = await source.fetchSigned(AbortSignal.timeout(options.timeoutMs ?? REMOTE_WAIT_MS));
  } catch (error) {
    writeCache(cachePath, attempted);
    if (error instanceof RemoteError) {
      return {
        ok: false,
        reason: error.reason,
        ...(error.status === undefined ? {} : { status: error.status }),
      };
    }
    return { ok: false, reason: 'unreachable' };
  }
  if (raw === null) {
    writeCache(cachePath, attempted);
    return { ok: false, reason: 'not_found' };
  }
  let kid = '';
  try {
    const header = JSON.parse(
      Buffer.from(String((raw as { protected?: unknown }).protected ?? ''), 'base64url').toString(
        'utf8',
      ),
    ) as { kid?: unknown };
    if (typeof header.kid === 'string') kid = header.kid;
  } catch {
    // verifySignedPolicy reports it as malformed.
  }
  const seenVersion = options.seen?.[kid];
  const verified = verifySignedPolicy(raw, config, {
    now,
    ...(seenVersion === undefined ? {} : { seenVersion }),
  });
  if (!verified.ok) {
    // Never kept: the previous good copy stays.
    writeCache(cachePath, attempted);
    return { ok: false, reason: verified.reason };
  }
  const changed = JSON.stringify(cache.signed) !== JSON.stringify(raw);
  writeCache(cachePath, {
    attemptedAt: now.toISOString(),
    fetchedAt: now.toISOString(),
    signed: raw,
  });
  return {
    ok: true,
    policyVersion: verified.value.policyVersion,
    kid: verified.value.kid,
    changed,
  };
}
