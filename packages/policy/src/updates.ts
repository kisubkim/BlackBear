// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import { z } from 'zod';
import { hostIsDenied } from './endpoint.js';
import { jwsSchema } from './signing.js';
import type { PolicyNote } from './policy.js';

/**
 * Update checks and installs (ADR 0015). Off unless the admin policy turns
 * them on; Blackbear then only talks to `source`, a static mirror folder made
 * by `npm run mirror`.
 *
 * With `keys`, the mirror's `release.json` must be a release list signed by
 * one of them: a flattened Ed25519 JWS like signed policies, but with
 * `"typ": "blackbear-release"` in the header so neither can stand in for the
 * other. Its payload names the version and the SHA-256 of every file.
 */

export const UPDATE_MODES = ['off', 'notify', 'auto'] as const;
export type UpdateMode = (typeof UPDATE_MODES)[number];

export const RELEASE_TYP = 'blackbear-release';
export const RELEASE_FILE = 'release.json';

const VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/;

const keySchema = z
  .object({
    kid: z.string().min(1).max(64),
    /** Raw 32-byte Ed25519 public key, base64url. */
    publicKey: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  })
  .strict();

export const updatesAdminSchema = z
  .object({
    /**
     * Unset: notify when policy-signing.json names a mirror (`updates.source`,
     * ADR 0028), otherwise off. "off" turns checks off even then.
     */
    mode: z.enum(UPDATE_MODES).optional(),
    /** Mirror folder URL; nothing outside it is fetched. Default: policy-signing.json's. */
    source: z.string().url().max(500).optional(),
    /** Public keys for the signed release list; without them only checksums are used. */
    keys: z.array(keySchema).max(8).default([]),
    /** Stay on this version: newer ones are not offered. */
    version: z.string().regex(VERSION).optional(),
    // An in-house mirror answers a few small files: hourly is light (was 24 before 0.9.1).
    checkIntervalHours: z.number().int().min(1).max(168).default(1),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.mode === 'auto' && value.keys.length === 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['keys'],
        message: '자동 설치(auto)는 서명 키(keys)가 있어야 합니다',
      });
    }
    if (value.source !== undefined && !/^https?:\/\//i.test(value.source)) {
      ctx.addIssue({ code: 'custom', path: ['source'], message: 'http(s) 주소여야 합니다' });
    }
  });

export type UpdatesAdmin = z.infer<typeof updatesAdminSchema>;

export interface UpdatePolicy {
  mode: UpdateMode;
  /** Mirror folder URL without a trailing slash; null when off. */
  source: string | null;
  keys: readonly z.infer<typeof keySchema>[];
  /** Pinned version, if any. */
  version: string | null;
  checkIntervalHours: number;
  /** The user's own choice to see the notice. */
  notify: boolean;
}

export const UPDATES_OFF: UpdatePolicy = {
  mode: 'off',
  source: null,
  keys: [],
  version: null,
  checkIntervalHours: 24,
  notify: false,
};

export function resolveUpdates(
  admin: UpdatesAdmin,
  /** The person's choice: a notice only (never more than the admin's), and whether to show it. */
  user: { notify: boolean; mode?: 'auto' | 'notify' | undefined },
  network: { requireTls: boolean; deniedHosts: readonly string[] },
  notes: PolicyNote[],
  /**
   * The mirror and keys of policy-signing.json (ADR 0028): automatic installs
   * of signed release lists by default; the policy's own settings win.
   */
  signing?: { source: string; keys: readonly { kid: string; publicKey: string }[] },
): UpdatePolicy {
  const mode = admin.mode ?? (signing ? 'auto' : 'off');
  if (mode === 'off') return UPDATES_OFF;
  const source = admin.source ?? signing?.source;
  if (source === undefined) {
    notes.push({
      kind: 'admin_entry_invalid',
      detail:
        'updates: 미러 주소가 없습니다(updates.source 또는 policy-signing.json의 updates.source)',
    });
    return UPDATES_OFF;
  }
  const url = new URL(source);
  if (network.requireTls && url.protocol !== 'https:') {
    notes.push({
      kind: 'admin_entry_invalid',
      detail: 'updates.source: network.model.requireTls 때문에 https만 가능',
    });
    return UPDATES_OFF;
  }
  if (hostIsDenied(url.hostname.toLowerCase(), network.deniedHosts)) {
    notes.push({ kind: 'admin_entry_denied_host', detail: `updates.source: ${url.hostname}` });
    return UPDATES_OFF;
  }
  return {
    // A person may lower automatic installs to notices, never raise them.
    mode: mode === 'auto' && user.mode === 'notify' ? 'notify' : mode,
    source: source.replace(/\/+$/, ''),
    // Without keys of its own, the policy's keys check the release list.
    keys: admin.keys.length > 0 ? admin.keys : mode === 'auto' && signing ? signing.keys : [],
    version: admin.version ?? null,
    checkIntervalHours: admin.checkIntervalHours,
    notify: user.notify,
  };
}

/** Compares dotted versions: negative when a < b. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

export function isVersion(text: string): boolean {
  return VERSION.test(text);
}

/**
 * The version to move to, or null: the mirror's newest, capped by the pinned
 * version, and only when higher than the running one (never back).
 */
export function targetVersion(
  current: string,
  latest: string,
  pinned: string | null,
): string | null {
  if (!isVersion(latest)) return null;
  const target = pinned !== null && compareVersions(latest, pinned) > 0 ? pinned : latest;
  return compareVersions(target, current) > 0 ? target : null;
}

const releaseSchema = z
  .object({
    version: z.string().regex(VERSION),
    issuedAt: z.string().datetime({ offset: true }),
    expiresAt: z.string().datetime({ offset: true }),
    files: z.record(z.string().regex(/^[\w.-]{1,200}$/), z.string().regex(/^[0-9a-f]{64}$/)),
  })
  .strict();

export type ReleaseList = z.infer<typeof releaseSchema>;

export type ReleaseFailure =
  'malformed' | 'unknown_key' | 'bad_signature' | 'not_yet_valid' | 'expired';

export const RELEASE_FAILURE_TEXT: Record<ReleaseFailure, string> = {
  malformed: '릴리스 목록(release.json)의 형식이 올바르지 않습니다',
  unknown_key: '정책에 없는 키로 서명된 릴리스 목록입니다',
  bad_signature: '릴리스 목록의 서명이 일치하지 않습니다',
  not_yet_valid: '릴리스 목록의 발급 시각이 아직 오지 않았습니다(시계 확인)',
  expired: '릴리스 목록의 유효 기간이 지났습니다',
};

const CLOCK_SKEW_MS = 5 * 60_000;
const headerSchema = z
  .object({ alg: z.literal('EdDSA'), kid: z.string().min(1).max(64), typ: z.literal(RELEASE_TYP) })
  .passthrough();

const b64url = (b: Buffer): string => b.toString('base64url');
const fromB64url = (s: string): Buffer => Buffer.from(s, 'base64url');

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/** Checks a signed release list against the keys from the admin policy. */
export function verifyReleaseList(
  raw: unknown,
  keys: UpdatePolicy['keys'],
  now: Date = new Date(),
): { ok: true; value: ReleaseList; kid: string } | { ok: false; reason: ReleaseFailure } {
  const jws = jwsSchema.safeParse(raw);
  if (!jws.success) return { ok: false, reason: 'malformed' };
  const header = headerSchema.safeParse(parseJson(fromB64url(jws.data.protected).toString('utf8')));
  if (!header.success) return { ok: false, reason: 'malformed' };
  const key = keys.find((k) => k.kid === header.data.kid);
  if (!key) return { ok: false, reason: 'unknown_key' };
  let valid: boolean;
  try {
    valid = verify(
      null,
      Buffer.from(`${jws.data.protected}.${jws.data.payload}`, 'ascii'),
      createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: key.publicKey }, format: 'jwk' }),
      fromB64url(jws.data.signature),
    );
  } catch {
    valid = false;
  }
  if (!valid) return { ok: false, reason: 'bad_signature' };
  const list = releaseSchema.safeParse(parseJson(fromB64url(jws.data.payload).toString('utf8')));
  if (!list.success) return { ok: false, reason: 'malformed' };
  const t = now.getTime();
  if (new Date(list.data.issuedAt).getTime() - CLOCK_SKEW_MS > t) {
    return { ok: false, reason: 'not_yet_valid' };
  }
  if (new Date(list.data.expiresAt).getTime() <= t) return { ok: false, reason: 'expired' };
  return { ok: true, value: list.data, kid: header.data.kid };
}

/** Signs a release list (`blackbear release sign`). */
export function signReleaseList(
  list: ReleaseList,
  privateKeyPem: string,
  kid: string,
): z.infer<typeof jwsSchema> {
  const protectedHeader = b64url(
    Buffer.from(JSON.stringify({ alg: 'EdDSA', kid, typ: RELEASE_TYP })),
  );
  const payload = b64url(Buffer.from(JSON.stringify(releaseSchema.parse(list))));
  const signature = sign(
    null,
    Buffer.from(`${protectedHeader}.${payload}`, 'ascii'),
    createPrivateKey(privateKeyPem),
  );
  return { protected: protectedHeader, payload, signature: b64url(signature) };
}
