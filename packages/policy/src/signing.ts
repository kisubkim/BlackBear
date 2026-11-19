// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto';
import { z } from 'zod';

/**
 * Signed admin policies (ADR 0012).
 *
 * The signed file is a JWS in flattened JSON form with EdDSA (Ed25519):
 *   { "protected": b64url({"alg":"EdDSA","kid":…}), "payload": b64url(envelope), "signature": b64url(sig) }
 * The envelope carries the policy and its validity:
 *   { "policyVersion": 7, "issuedAt": "…", "expiresAt": "…", "policy": { …admin policy… } }
 *
 * Public keys are pinned in `policy-signing.json` next to the policy (written
 * by the installer, protected like the policy). When that file exists every
 * policy must be signed by one of its keys; a bad signature, an unknown key,
 * an expired policy or a lower version than already seen (rollback) makes the
 * policy invalid, which means default deny.
 */

export const SIGNING_FILE = 'policy-signing.json';

export const signingConfigSchema = z
  .object({
    keys: z
      .array(
        z
          .object({
            kid: z.string().min(1).max(64),
            /** Raw 32-byte Ed25519 public key, base64url. */
            publicKey: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
          })
          .strict(),
      )
      .min(1),
    /** Policies with a lower version are refused (rollback floor set by the admin). */
    minPolicyVersion: z.number().int().min(0).default(0),
    /** Policy server (ADR 0016): the same signed file, fetched over HTTP(S). */
    remote: z
      .object({
        url: z
          .string()
          .url()
          .max(500)
          .refine((u) => /^https?:\/\//i.test(u), 'http(s) 주소여야 합니다'),
        refreshMinutes: z.number().int().min(5).max(1440).default(60),
      })
      .strict()
      .optional(),
    /**
     * The mirror PCs look for new versions in (ADR 0028), written by
     * prepare-policy; checks then default to notify unless the policy says otherwise.
     */
    updates: z
      .object({
        source: z
          .string()
          .url()
          .max(500)
          .refine((u) => /^https?:\/\//i.test(u), 'http(s) 주소여야 합니다'),
      })
      .strict()
      .optional(),
  })
  .strict();
export type SigningConfig = z.infer<typeof signingConfigSchema>;

const envelopeSchema = z
  .object({
    policyVersion: z.number().int().min(1),
    issuedAt: z.string().datetime({ offset: true }),
    expiresAt: z.string().datetime({ offset: true }),
    policy: z.unknown(),
  })
  .strict();

const headerSchema = z
  .object({ alg: z.literal('EdDSA'), kid: z.string().min(1).max(64) })
  .passthrough();

export const jwsSchema = z
  .object({
    protected: z.string().min(1),
    payload: z.string().min(1),
    signature: z.string().min(1),
  })
  .strict();

export function isSignedPolicy(raw: unknown): boolean {
  return jwsSchema.safeParse(raw).success;
}

export type SignatureFailure =
  'malformed' | 'unknown_key' | 'bad_signature' | 'not_yet_valid' | 'expired' | 'rollback';

export const SIGNATURE_FAILURE_TEXT: Record<SignatureFailure, string> = {
  malformed: '서명된 정책의 형식이 올바르지 않습니다',
  unknown_key: '고정된 공개 키가 아닌 키로 서명되었습니다',
  bad_signature: '서명이 일치하지 않습니다(파일이 바뀌었거나 다른 키)',
  not_yet_valid: '발급 시각이 아직 오지 않았습니다(시계 확인)',
  expired: '정책의 유효 기간이 지났습니다',
  rollback: '이미 적용한 것보다 낮은 정책 버전입니다(롤백 방지)',
};

export interface VerifiedPolicy {
  policy: unknown;
  kid: string;
  policyVersion: number;
  issuedAt: Date;
  expiresAt: Date;
}

const b64url = (b: Buffer): string => b.toString('base64url');
const fromB64url = (s: string): Buffer => Buffer.from(s, 'base64url');

function publicKeyObject(raw: string) {
  return createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: raw }, format: 'jwk' });
}

/** Allowed clock difference between the signer and this PC. */
const CLOCK_SKEW_MS = 5 * 60_000;

/**
 * Checks a flattened JWS against the pinned keys, its validity period and the
 * highest version seen so far (`seenVersion`, per key id).
 */
export function verifySignedPolicy(
  raw: unknown,
  config: SigningConfig,
  options: { now?: Date; seenVersion?: number } = {},
): { ok: true; value: VerifiedPolicy } | { ok: false; reason: SignatureFailure } {
  const jws = jwsSchema.safeParse(raw);
  if (!jws.success) return { ok: false, reason: 'malformed' };
  let header: z.infer<typeof headerSchema>;
  try {
    const parsed = headerSchema.safeParse(
      JSON.parse(fromB64url(jws.data.protected).toString('utf8')),
    );
    if (!parsed.success) return { ok: false, reason: 'malformed' };
    header = parsed.data;
  } catch {
    return { ok: false, reason: 'malformed' };
  }
  const key = config.keys.find((k) => k.kid === header.kid);
  if (!key) return { ok: false, reason: 'unknown_key' };
  const signingInput = Buffer.from(`${jws.data.protected}.${jws.data.payload}`, 'ascii');
  let valid: boolean;
  try {
    valid = verify(
      null,
      signingInput,
      publicKeyObject(key.publicKey),
      fromB64url(jws.data.signature),
    );
  } catch {
    valid = false;
  }
  if (!valid) return { ok: false, reason: 'bad_signature' };
  let envelope: z.infer<typeof envelopeSchema>;
  try {
    const parsed = envelopeSchema.safeParse(
      JSON.parse(fromB64url(jws.data.payload).toString('utf8')),
    );
    if (!parsed.success) return { ok: false, reason: 'malformed' };
    envelope = parsed.data;
  } catch {
    return { ok: false, reason: 'malformed' };
  }
  const now = (options.now ?? new Date()).getTime();
  const issuedAt = new Date(envelope.issuedAt);
  const expiresAt = new Date(envelope.expiresAt);
  if (issuedAt.getTime() - CLOCK_SKEW_MS > now) return { ok: false, reason: 'not_yet_valid' };
  if (expiresAt.getTime() <= now) return { ok: false, reason: 'expired' };
  const floor = Math.max(config.minPolicyVersion, options.seenVersion ?? 0);
  if (envelope.policyVersion < floor) return { ok: false, reason: 'rollback' };
  return {
    ok: true,
    value: {
      policy: envelope.policy,
      kid: header.kid,
      policyVersion: envelope.policyVersion,
      issuedAt,
      expiresAt,
    },
  };
}

/** A new Ed25519 key pair: the private key as PKCS#8 PEM, the public key as raw base64url. */
export function generateSigningKey(): { privateKeyPem: string; publicKey: string } {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const jwk = publicKey.export({ format: 'jwk' });
  return {
    privateKeyPem: privateKey.export({ format: 'pem', type: 'pkcs8' }).toString(),
    publicKey: String(jwk.x),
  };
}

/** Signs a policy (for `blackbear policy sign`). */
export function signPolicy(
  policy: unknown,
  privateKeyPem: string,
  options: { kid: string; policyVersion: number; issuedAt: Date; expiresAt: Date },
): z.infer<typeof jwsSchema> {
  const protectedHeader = b64url(Buffer.from(JSON.stringify({ alg: 'EdDSA', kid: options.kid })));
  const payload = b64url(
    Buffer.from(
      JSON.stringify({
        policyVersion: options.policyVersion,
        issuedAt: options.issuedAt.toISOString(),
        expiresAt: options.expiresAt.toISOString(),
        policy,
      }),
    ),
  );
  const signature = sign(
    null,
    Buffer.from(`${protectedHeader}.${payload}`, 'ascii'),
    createPrivateKey(privateKeyPem),
  );
  return { protected: protectedHeader, payload, signature: b64url(signature) };
}
