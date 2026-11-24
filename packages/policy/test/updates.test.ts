// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { describe, expect, it } from 'vitest';
import {
  compareVersions,
  generateSigningKey,
  UserConfigSchema,
  parseAdminPolicy,
  resolvePolicy,
  signPolicy,
  signReleaseList,
  targetVersion,
  verifyReleaseList,
} from '@blackbear/policy';
import type { ReleaseList } from '@blackbear/policy';
import { policyFrom } from './helpers.js';

const SOURCE = 'https://files.corp.local/blackbear';
const key = generateSigningKey();
const keys = [{ kid: 'corp', publicKey: key.publicKey }];

const LIST: ReleaseList = {
  version: '0.4.0',
  issuedAt: '2026-10-31T00:00:00Z',
  expiresAt: '2027-01-31T00:00:00Z',
  files: { 'Blackbear-0.4.0-win-x64.zip': 'a'.repeat(64) },
};
const NOW = new Date('2026-11-01T00:00:00Z');

const admin = (updates: unknown) => ({ schemaVersion: 3, updates });
const adminPolicy = (raw: unknown) => {
  const parsed = parseAdminPolicy(raw);
  if (!parsed.success) throw new Error('invalid test policy');
  return parsed.data;
};

describe('update policy (ADR 0015)', () => {
  it('is off without an admin policy or by default', () => {
    expect(policyFrom(null).updates.mode).toBe('off');
    expect(policyFrom({ schemaVersion: 3 }).updates).toMatchObject({ mode: 'off', source: null });
  });

  it('installs signed releases by default from the mirror in policy-signing.json, unless the policy says off (ADR 0028)', () => {
    const resolve = (updates: unknown, signing?: string) =>
      resolvePolicy({
        admin: {
          source: { status: 'loaded', path: 'admin.json' },
          policy: adminPolicy(updates === undefined ? { schemaVersion: 3 } : admin(updates)),
          ...(signing ? { signingUpdates: { source: signing, keys } } : {}),
        },
        user: {
          source: { status: 'absent', path: 'user.json' },
          config: UserConfigSchema.parse({}),
        },
      });
    expect(resolve(undefined, `${SOURCE}/mirror/`).updates).toMatchObject({
      mode: 'auto',
      source: `${SOURCE}/mirror`,
      keys,
    });
    // An explicit notify checks checksums only, as before.
    expect(resolve({ mode: 'notify' }, `${SOURCE}/mirror`).updates).toMatchObject({
      mode: 'notify',
      keys: [],
    });
    expect(resolve({ mode: 'off' }, `${SOURCE}/mirror`).updates.mode).toBe('off');
    // The policy's own mirror and mode win.
    expect(resolve({ mode: 'notify', source: SOURCE }, `${SOURCE}/mirror`).updates.source).toBe(
      SOURCE,
    );
    // Without any mirror: off, and an explicit mode says why.
    expect(resolve(undefined).updates.mode).toBe('off');
    const noMirror = resolve({ mode: 'notify' });
    expect(noMirror.updates.mode).toBe('off');
    expect(noMirror.notes.map((n) => n.detail).join('\n')).toContain('미러 주소가 없습니다');
  });

  it('needs keys for automatic installs, and an http(s) mirror', () => {
    expect(parseAdminPolicy(admin({ mode: 'notify' })).success).toBe(true);
    expect(parseAdminPolicy(admin({ mode: 'auto', source: SOURCE })).success).toBe(false);
    expect(parseAdminPolicy(admin({ mode: 'notify', source: 'ftp://x/bb' })).success).toBe(false);
    expect(parseAdminPolicy(admin({ mode: 'auto', source: SOURCE, keys })).success).toBe(true);
  });

  it('resolves the mirror and lets the user only turn the notice off', () => {
    const on = policyFrom(admin({ mode: 'notify', source: `${SOURCE}/`, version: '0.4.0' }));
    expect(on.updates).toMatchObject({
      mode: 'notify',
      source: SOURCE,
      version: '0.4.0',
      checkIntervalHours: 1,
      notify: true,
    });
    const quiet = policyFrom(admin({ mode: 'notify', source: SOURCE }), {
      updates: { notify: false },
    });
    expect(quiet.updates).toMatchObject({ mode: 'notify', notify: false });
    // A user setting never turns checks on, raises notices to installs, or changes the mirror.
    expect(policyFrom({ schemaVersion: 3 }, { updates: { mode: 'auto' } }).updates.mode).toBe(
      'off',
    );
    expect(
      policyFrom(admin({ mode: 'notify', source: SOURCE }), { updates: { mode: 'auto' } }).updates
        .mode,
    ).toBe('notify');
    expect(() => policyFrom({ schemaVersion: 3 }, { updates: { source: SOURCE } })).toThrow();
  });

  it('lets the user lower automatic installs to notices (ADR 0032)', () => {
    const key = { kid: 'corp', publicKey: 'A'.repeat(43) };
    const auto = admin({ mode: 'auto', source: SOURCE, keys: [key] });
    expect(policyFrom(auto).updates.mode).toBe('auto');
    expect(policyFrom(auto, { updates: { mode: 'notify' } }).updates).toMatchObject({
      mode: 'notify',
      source: SOURCE,
    });
  });

  it('follows requireTls and denied hosts', () => {
    const plain = policyFrom({
      schemaVersion: 3,
      network: { model: { requireTls: true } },
      updates: { mode: 'notify', source: 'http://files.corp.local/bb' },
    });
    expect(plain.updates.mode).toBe('off');
    expect(plain.notes.map((n) => n.detail).join()).toContain('updates.source');
    const denied = policyFrom({
      schemaVersion: 3,
      network: { model: { deny: ['files.corp.local'] } },
      updates: { mode: 'notify', source: SOURCE },
    });
    expect(denied.updates.mode).toBe('off');
  });

  it('only moves forward, up to a pinned version', () => {
    expect(compareVersions('0.10.0', '0.9.9')).toBeGreaterThan(0);
    expect(targetVersion('0.3.1', '0.4.0', null)).toBe('0.4.0');
    expect(targetVersion('0.3.1', '0.3.1', null)).toBeNull();
    expect(targetVersion('0.3.1', '0.3.0', null)).toBeNull();
    expect(targetVersion('0.3.1', '0.5.0', '0.4.0')).toBe('0.4.0');
    expect(targetVersion('0.4.0', '0.5.0', '0.4.0')).toBeNull();
    expect(targetVersion('0.3.1', 'latest', null)).toBeNull();
  });
});

describe('signed release list', () => {
  const signed = signReleaseList(LIST, key.privateKeyPem, 'corp');

  it('accepts a list signed by a pinned key', () => {
    const result = verifyReleaseList(signed, keys, NOW);
    expect(result).toMatchObject({ ok: true, kid: 'corp', value: { version: '0.4.0' } });
  });

  it('refuses changed, foreign, expired or early lists', () => {
    const other = generateSigningKey();
    const tampered = {
      ...signed,
      payload: Buffer.from(JSON.stringify({ ...LIST, version: '9.9.9' })).toString('base64url'),
    };
    expect(verifyReleaseList(tampered, keys, NOW)).toEqual({ ok: false, reason: 'bad_signature' });
    expect(
      verifyReleaseList(signReleaseList(LIST, other.privateKeyPem, 'corp'), keys, NOW),
    ).toEqual({ ok: false, reason: 'bad_signature' });
    expect(verifyReleaseList(signReleaseList(LIST, key.privateKeyPem, 'x'), keys, NOW)).toEqual({
      ok: false,
      reason: 'unknown_key',
    });
    expect(verifyReleaseList(signed, keys, new Date('2027-02-01T00:00:00Z'))).toEqual({
      ok: false,
      reason: 'expired',
    });
    expect(verifyReleaseList(signed, keys, new Date('2026-10-30T00:00:00Z'))).toEqual({
      ok: false,
      reason: 'not_yet_valid',
    });
    expect(verifyReleaseList({ hello: 1 }, keys, NOW)).toEqual({ ok: false, reason: 'malformed' });
  });

  it('cannot be swapped with a signed policy', () => {
    // Same key, same JWS shape: a signed policy is not a release list.
    const policy = signPolicy({ schemaVersion: 3 }, key.privateKeyPem, {
      kid: 'corp',
      policyVersion: 1,
      issuedAt: new Date('2026-10-31T00:00:00Z'),
      expiresAt: new Date('2027-01-31T00:00:00Z'),
    });
    expect(verifyReleaseList(policy, keys, NOW)).toEqual({ ok: false, reason: 'malformed' });
  });
});
