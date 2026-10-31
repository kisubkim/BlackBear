// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  SIGNING_FILE,
  generateSigningKey,
  loadAdminPolicy,
  posixTrust,
  resolvePolicy,
  signPolicy,
  UserConfigSchema,
} from '@blackbear/policy';
import type { AdminPolicyLoad } from '@blackbear/policy';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const POLICY = {
  schemaVersion: 3,
  network: { model: { allow: [{ url: 'http://10.0.0.5:8000/v1' }] } },
  modelProfiles: { '*': {} },
};
const NOW = new Date('2026-10-27T00:00:00Z');
const DAY = 86_400_000;

function setup(
  options: { policyVersion?: number; expiresIn?: number; issuedIn?: number; key?: string } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), 'bb-sign-'));
  dirs.push(dir);
  const pinned = generateSigningKey();
  const signer = options.key ?? pinned.privateKeyPem;
  const path = join(dir, 'policy.json');
  writeFileSync(
    path,
    JSON.stringify(
      signPolicy(POLICY, signer, {
        kid: 'corp-2026',
        policyVersion: options.policyVersion ?? 5,
        issuedAt: new Date(NOW.getTime() + (options.issuedIn ?? -DAY)),
        expiresAt: new Date(NOW.getTime() + (options.expiresIn ?? 30 * DAY)),
      }),
    ),
  );
  writeFileSync(
    join(dir, SIGNING_FILE),
    JSON.stringify({ keys: [{ kid: 'corp-2026', publicKey: pinned.publicKey }] }),
  );
  return { dir, path, state: join(dir, 'state.json'), pinned };
}

const load = (path: string, state?: string, now = NOW): AdminPolicyLoad =>
  loadAdminPolicy({
    systemPath: path,
    env: {},
    now,
    trust: () => ({ level: 'managed', reasons: [] }),
    ...(state ? { statePath: state } : {}),
  });

/** What the policy allows once resolved: nothing at all when it was refused. */
function endpoints(l: AdminPolicyLoad): number {
  return resolvePolicy({
    admin: l,
    user: { source: { status: 'absent', path: 'u' }, config: UserConfigSchema.parse({}) },
  }).network.allowedEndpoints.length;
}

describe('signed admin policy (ADR 0012)', () => {
  it('accepts a policy signed with the pinned key and reports its version', () => {
    const { path } = setup();
    const l = load(path);
    expect(l.source.status).toBe('loaded');
    expect(l.source.signed).toEqual({
      kid: 'corp-2026',
      policyVersion: 5,
      expiresAt: new Date(NOW.getTime() + 30 * DAY).toISOString(),
      origin: 'file',
    });
    expect(endpoints(l)).toBe(1);
  });

  it('refuses a changed file, another key, an expired or future policy: default deny', () => {
    const tampered = setup();
    const jws = JSON.parse(readFileSync(tampered.path, 'utf8')) as { payload: string };
    const body = JSON.parse(Buffer.from(jws.payload, 'base64url').toString('utf8')) as {
      policy: { modelProfiles: Record<string, unknown> };
    };
    body.policy.modelProfiles['gpt-x'] = {};
    jws.payload = Buffer.from(JSON.stringify(body)).toString('base64url');
    writeFileSync(tampered.path, JSON.stringify(jws));

    const cases: [AdminPolicyLoad, string][] = [
      [load(tampered.path), 'bad_signature'],
      [load(setup({ key: generateSigningKey().privateKeyPem }).path), 'bad_signature'],
      [load(setup({ expiresIn: -1 }).path), 'expired'],
      [load(setup({ issuedIn: DAY }).path), 'not_yet_valid'],
    ];
    for (const [l, reason] of cases) {
      expect(l.source.status).toBe('invalid');
      expect(l.signatureFailure).toBe(reason);
      expect(endpoints(l)).toBe(0);
    }
  });

  it('refuses an older version than already applied, and below the admin floor (rollback)', () => {
    const newer = setup({ policyVersion: 7 });
    expect(load(newer.path, newer.state).source.status).toBe('loaded');
    expect(JSON.parse(readFileSync(newer.state, 'utf8'))).toEqual({ versions: { 'corp-2026': 7 } });
    // The same folder gets an older signed policy (same key).
    const older = signPolicy(POLICY, newer.pinned.privateKeyPem, {
      kid: 'corp-2026',
      policyVersion: 6,
      issuedAt: new Date(NOW.getTime() - DAY),
      expiresAt: new Date(NOW.getTime() + DAY),
    });
    writeFileSync(newer.path, JSON.stringify(older));
    const rolledBack = load(newer.path, newer.state);
    expect(rolledBack.signatureFailure).toBe('rollback');
    expect(endpoints(rolledBack)).toBe(0);

    const floor = setup({ policyVersion: 2 });
    writeFileSync(
      join(floor.dir, SIGNING_FILE),
      JSON.stringify({
        keys: [{ kid: 'corp-2026', publicKey: floor.pinned.publicKey }],
        minPolicyVersion: 3,
      }),
    );
    expect(load(floor.path).signatureFailure).toBe('rollback');
  });

  it('requires a signature once keys are pinned, and a key file for a signed policy', () => {
    const pinned = setup();
    writeFileSync(pinned.path, JSON.stringify(POLICY));
    const unsigned = load(pinned.path);
    expect(unsigned.source.status).toBe('invalid');
    expect(unsigned.signatureFailure).toBe('malformed');

    const keyless = setup();
    rmSync(join(keyless.dir, SIGNING_FILE));
    const l = load(keyless.path);
    expect(l.source.status).toBe('invalid');
    expect(l.issues[0]?.message).toContain(SIGNING_FILE);
  });
});

describe('policy location trust (ADR 0012)', () => {
  it('marks the developer override as unmanaged whatever the permissions', () => {
    const { path } = setup();
    const l = loadAdminPolicy({
      systemPath: join(tmpdir(), 'bb-none', 'policy.json'),
      env: { BLACKBEAR_ADMIN_POLICY: path },
      now: NOW,
      trust: () => ({ level: 'managed', reasons: [] }),
    });
    expect(l.trust?.level).toBe('unmanaged');
    expect(l.trust?.reasons[0]).toContain('BLACKBEAR_ADMIN_POLICY');
  });

  it.skipIf(process.platform === 'win32')('detects a policy a user can write (POSIX)', () => {
    const { path } = setup();
    chmodSync(path, 0o666);
    const t = posixTrust([path]);
    expect(t.level).toBe('unmanaged');
    expect(t.reasons.join('\n')).toMatch(/쓸 수 있음|root 소유가 아님/);
  });
});
