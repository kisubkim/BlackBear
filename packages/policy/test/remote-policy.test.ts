// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  SIGNING_FILE,
  fetchRemotePolicy,
  generateSigningKey,
  loadAdminPolicy,
  remotePolicyConfig,
  remotePolicyDue,
  resolvePolicy,
  signPolicy,
  UserConfigSchema,
} from '@blackbear/policy';
import type { AdminPolicyLoad, SigningConfig } from '@blackbear/policy';

const NOW = new Date('2026-10-31T00:00:00Z');
const DAY = 86_400_000;
const key = generateSigningKey();

const policyFor = (host: string) => ({
  schemaVersion: 3,
  network: { model: { allow: [{ url: `http://${host}:8000/v1` }] } },
  modelProfiles: { '*': {} },
});
const signed = (version: number, host: string, expiresIn = 30 * DAY, pem = key.privateKeyPem) =>
  signPolicy(policyFor(host), pem, {
    kid: 'corp',
    policyVersion: version,
    issuedAt: new Date(NOW.getTime() - DAY),
    expiresAt: new Date(NOW.getTime() + expiresIn),
  });

/** What the server answers: a body, a redirect, an error, or a hang. */
let answer: { status: number; body?: string; location?: string; hang?: boolean };
let server: Server;
let url: string;
beforeAll(async () => {
  server = createServer((_req, res) => {
    if (answer.hang) return;
    res.writeHead(answer.status, answer.location ? { location: answer.location } : {});
    res.end(answer.body ?? '');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  url = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}/policy.json`;
});
afterAll(() => server.close());

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function setup(fileVersion = 1) {
  const dir = mkdtempSync(join(tmpdir(), 'bb-remote-'));
  dirs.push(dir);
  const path = join(dir, 'policy.json');
  writeFileSync(path, JSON.stringify(signed(fileVersion, '10.0.0.1')));
  writeFileSync(
    join(dir, SIGNING_FILE),
    JSON.stringify({
      keys: [{ kid: 'corp', publicKey: key.publicKey }],
      remote: { url, refreshMinutes: 60 },
    }),
  );
  const config = remotePolicyConfig({ systemPath: path, env: {} }) as SigningConfig;
  return { dir, path, config, cache: join(dir, 'remote.json'), state: join(dir, 'state.json') };
}

const load = (s: ReturnType<typeof setup>, now = NOW, state = true): AdminPolicyLoad =>
  loadAdminPolicy({
    systemPath: s.path,
    env: {},
    now,
    trust: () => ({ level: 'managed', reasons: [] }),
    remoteCachePath: s.cache,
    ...(state ? { statePath: s.state } : {}),
  });

const hosts = (l: AdminPolicyLoad): string[] =>
  resolvePolicy({
    admin: l,
    user: { source: { status: 'absent', path: 'u' }, config: UserConfigSchema.parse({}) },
  }).network.allowedEndpoints.map((e) => e.host);

describe('update mirror in policy-signing.json (ADR 0028)', () => {
  it('turns automatic updates on from the signing file of a signed policy', () => {
    const s = setup();
    writeFileSync(
      join(s.dir, SIGNING_FILE),
      JSON.stringify({
        keys: [{ kid: 'corp', publicKey: key.publicKey }],
        remote: { url, refreshMinutes: 60 },
        updates: { source: 'https://files.corp.local/blackbear/mirror' },
      }),
    );
    const l = load(s);
    expect(l.signingUpdates).toEqual({
      source: 'https://files.corp.local/blackbear/mirror',
      keys: [{ kid: 'corp', publicKey: key.publicKey }],
    });
    const policy = resolvePolicy({
      admin: l,
      user: { source: { status: 'absent', path: 'u' }, config: UserConfigSchema.parse({}) },
    });
    expect(policy.updates).toMatchObject({
      mode: 'auto',
      source: 'https://files.corp.local/blackbear/mirror',
    });
    // Without it, as before: off.
    expect(load(setup()).signingUpdates).toBeUndefined();
  });
});

describe('policy server (ADR 0016)', () => {
  it('keeps a verified newer policy and uses it instead of the file', async () => {
    const s = setup();
    expect(remotePolicyDue(s.config, s.cache, NOW)).toBe(true);
    answer = { status: 200, body: JSON.stringify(signed(2, '10.0.0.2')) };
    const result = await fetchRemotePolicy({ config: s.config, cachePath: s.cache, now: NOW });
    expect(result).toEqual({ ok: true, policyVersion: 2, kid: 'corp', changed: true });
    expect(remotePolicyDue(s.config, s.cache, NOW)).toBe(false);
    const l = load(s);
    expect(l.source.signed).toMatchObject({ policyVersion: 2, origin: 'remote' });
    expect(hosts(l)).toEqual(['10.0.0.2']);
  });

  it('never keeps a changed, foreign or unreadable answer', async () => {
    const s = setup();
    answer = { status: 200, body: JSON.stringify(signed(2, '10.0.0.2')) };
    await fetchRemotePolicy({ config: s.config, cachePath: s.cache, now: NOW });
    const good = readFileSync(s.cache, 'utf8');
    const forged = signed(3, '10.9.9.9', 30 * DAY, generateSigningKey().privateKeyPem);
    const cases: [typeof answer, string][] = [
      [{ status: 200, body: JSON.stringify(forged) }, 'bad_signature'],
      [{ status: 200, body: 'not json' }, 'not_json'],
      [{ status: 302, location: 'http://example.com/' }, 'redirect'],
      [{ status: 500 }, 'http_error'],
      [{ status: 404 }, 'not_found'],
      [{ status: 0, hang: true }, 'unreachable'],
    ];
    for (const [served, reason] of cases) {
      answer = served;
      const result = await fetchRemotePolicy({
        config: s.config,
        cachePath: s.cache,
        now: NOW,
        timeoutMs: 300,
      });
      expect(result, reason).toMatchObject({ ok: false, reason });
      expect(JSON.parse(readFileSync(s.cache, 'utf8')).signed).toEqual(JSON.parse(good).signed);
    }
    expect(hosts(load(s))).toEqual(['10.0.0.2']);
  });

  it('refuses an older policy from the server (rollback)', async () => {
    const s = setup(3);
    expect(load(s).source.signed?.policyVersion).toBe(3);
    answer = { status: 200, body: JSON.stringify(signed(2, '10.0.0.2')) };
    const result = await fetchRemotePolicy({
      config: s.config,
      cachePath: s.cache,
      now: NOW,
      seen: { corp: 3 },
    });
    expect(result).toMatchObject({ ok: false, reason: 'rollback' });
    expect(hosts(load(s))).toEqual(['10.0.0.1']);
  });

  it('goes back to the file when the server copy expires, unless the file is older than seen', async () => {
    const s = setup(1);
    answer = { status: 200, body: JSON.stringify(signed(2, '10.0.0.2', 2 * DAY)) };
    await fetchRemotePolicy({ config: s.config, cachePath: s.cache, now: NOW });
    const later = new Date(NOW.getTime() + 3 * DAY);
    // Without a rollback record the file applies again.
    const fallback = load(s, later, false);
    expect(fallback.source.signed).toMatchObject({ policyVersion: 1, origin: 'file' });
    expect(hosts(fallback)).toEqual(['10.0.0.1']);
    // Version 2 was seen on this PC: the older file is refused too, so nothing is allowed.
    expect(load(s).source.signed?.policyVersion).toBe(2);
    const denied = load(s, later);
    expect(denied.source.status).toBe('invalid');
    expect(hosts(denied)).toEqual([]);
  });

  it('is off without a remote entry in the signing file', () => {
    const s = setup();
    writeFileSync(
      join(s.dir, SIGNING_FILE),
      JSON.stringify({ keys: [{ kid: 'corp', publicKey: key.publicKey }] }),
    );
    expect(remotePolicyConfig({ systemPath: s.path, env: {} })).toBeNull();
  });
});
