// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { createHash, generateKeyPairSync } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  Sessions,
  Throttle,
  checkLogin,
  readUsers,
  removeUser,
  setUser,
} from '../console/auth.mjs';
import { classify, computeStats, parseLine } from '../console/stats.mjs';
import { parseArgs, start } from '../console/console.mjs';
import { importPrivateKey, matchKey, signPolicy } from '../console/public/sign.js';
import { readSigned, signatureMatches } from '../publish-policy.mjs';

const kit = join(__dirname, '..');
const bundle = join(kit, '..', '..', 'dist', 'release', 'blackbear.mjs');
const sha = (d: string): string => createHash('sha256').update(d).digest('hex');
// The console's JSON answers, read loosely in tests.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const json = async (r: Response | Promise<Response>): Promise<any> => (await r).json();

function keyPair(kid = 'corp') {
  const k = generateKeyPairSync('ed25519');
  return {
    pem: k.privateKey.export({ format: 'pem', type: 'pkcs8' }).toString(),
    signing: { keys: [{ kid, publicKey: String(k.publicKey.export({ format: 'jwk' }).x) }] },
  };
}

describe('console accounts', () => {
  it('stores scrypt hashes, checks logins, changes and removes accounts', async () => {
    const file = join(mkdtempSync(join(tmpdir(), 'bb-users-')), 'users.json');
    await expect(setUser(file, 'admin', 'short')).rejects.toThrow('12자');
    await expect(setUser(file, 'bad name', 'long-enough-password')).rejects.toThrow('계정 이름');
    expect(await setUser(file, 'admin', 'correct horse battery')).toBe('added');
    const stored = readFileSync(file, 'utf8');
    expect(stored).not.toContain('correct horse');
    expect(readUsers(file).users[0]?.hash.startsWith('scrypt$')).toBe(true);
    expect(await checkLogin(file, 'admin', 'correct horse battery')).toBe(true);
    expect(await checkLogin(file, 'admin', 'wrong password!!')).toBe(false);
    expect(await checkLogin(file, 'nobody', 'correct horse battery')).toBe(false);
    expect(await setUser(file, 'admin', 'another long password')).toBe('changed');
    expect(await checkLogin(file, 'admin', 'correct horse battery')).toBe(false);
    removeUser(file, 'admin');
    expect(readUsers(file).users).toEqual([]);
    expect(() => removeUser(file, 'admin')).toThrow('계정이 없습니다');
  });

  it('ends idle and old sessions and blocks repeated failures', () => {
    const s = new Sessions({ idleMs: 1000, maxMs: 5000 });
    const token = s.create('admin', 0);
    expect(s.get(token, 900)?.user).toBe('admin');
    expect(s.get(token, 1800)?.user).toBe('admin'); // kept alive by use
    expect(s.get(token, 3000)).toBeNull(); // idle too long
    const t2 = s.create('admin', 0);
    for (let at = 900; at < 5000; at += 900) expect(s.get(t2, at)).not.toBeNull();
    expect(s.get(t2, 5400)).toBeNull(); // too old
    expect(s.get('made-up')).toBeNull();

    const th = new Throttle({ limit: 3, windowMs: 1000, blockMs: 5000 });
    th.fail('ip', 0);
    th.fail('ip', 100);
    expect(th.blocked('ip', 200)).toBe(false);
    th.fail('ip', 300);
    expect(th.blocked('ip', 400)).toBe(true);
    expect(th.blocked('ip', 6000)).toBe(false);
  });
});

describe('console statistics', () => {
  it('reads the kit, nginx and IIS logs and counts without addresses', () => {
    const kitLine = parseLine(
      '2026-11-17T01:00:00.000Z 10.0.0.7 GET /blackbear/mirror/Blackbear-0.8.5-x64.msi 200 123',
    );
    expect(kitLine?.path).toBe('/blackbear/mirror/Blackbear-0.8.5-x64.msi');
    const nginx = parseLine(
      '10.0.0.8 - - [17/Nov/2026:10:00:00 +0900] "GET /blackbear/policy/policy.json?x=1 HTTP/1.1" 304 0 "-" "node"',
    );
    expect(nginx?.time.toISOString()).toBe('2026-11-17T01:00:00.000Z');
    expect(nginx?.path).toBe('/blackbear/policy/policy.json');
    const state = {};
    expect(
      parseLine(
        '#Fields: date time s-ip cs-method cs-uri-stem cs-uri-query s-port cs-username c-ip sc-status',
        state,
      ),
    ).toBeNull();
    const iis = parseLine(
      '2026-11-17 01:00:00 10.0.0.1 GET /blackbear/mirror/get.ps1 - 443 - 10.0.0.9 200',
      state,
    );
    expect(iis?.ip).toBe('10.0.0.9');
    expect(classify('/blackbear/mirror/get.ps1')).toEqual({ kind: 'install', name: 'get.ps1' });
    expect(classify('/blackbear/mirror/SHA256SUMS.txt')).toBeNull();

    const now = new Date('2026-11-17T12:00:00Z');
    const stats = computeStats(
      [
        kitLine,
        nginx,
        iis,
        parseLine('2026-11-17T02:00:00.000Z 10.0.0.8 GET /blackbear/policy/policy.json 200 400'),
        parseLine('2026-11-10T02:00:00.000Z 10.0.0.20 GET /blackbear/policy/policy.json 200 400'),
        parseLine('2026-11-17T02:00:00.000Z 10.0.0.7 GET /blackbear/mirror/latest.txt 200 6'),
        parseLine(
          '2026-11-17T02:00:00.000Z 10.0.0.7 GET /blackbear/mirror/Blackbear-0.8.5-x64.msi 404 0',
        ),
        parseLine(
          '2026-09-01T02:00:00.000Z 10.0.0.7 GET /blackbear/mirror/Blackbear-0.8.0-x64.msi 200 1',
        ),
      ].filter((e) => e !== null),
      { now, days: 14 },
    );
    expect(stats.downloads).toEqual({ 'Blackbear-0.8.5-x64.msi': 1 });
    expect(stats.installs['get.ps1']).toBe(1);
    expect(stats.updateChecks).toBe(1);
    expect(stats.policy).toEqual({ fetches: 3, clients24h: 1, clients7d: 1 });
    expect(stats.daily).toHaveLength(14);
    expect(stats.daily.at(-1)).toEqual({
      date: '2026-11-17',
      downloads: 1,
      installs: 1,
      policy: 2,
    });
    expect(JSON.stringify(stats)).not.toContain('10.0.0');
  });
});

describe('browser signing (sign.js)', () => {
  it('makes a policy that the server and Blackbear accept', async () => {
    const k = keyPair('corp-2026');
    const { key, publicKey } = await importPrivateKey(k.pem);
    expect(matchKey(k.signing, publicKey)).toBe('corp-2026');
    expect(matchKey(keyPair().signing, publicKey)).toBeNull();
    const signed = await signPolicy(
      { schemaVersion: 3 },
      { key, kid: 'corp-2026', version: 7, expires: '2099-01-31' },
    );
    const read = readSigned(JSON.stringify(signed));
    expect(read.version).toBe(7);
    expect(read.expiresAt.toISOString()).toBe('2099-01-31T23:59:59.000Z');
    expect(signatureMatches(read, JSON.stringify(k.signing))).toBe(true);
    await expect(importPrivateKey('not a key')).rejects.toThrow('개인 키 파일 형식');
  });
});

describe('console server', () => {
  let server: Server;
  let base: string;
  const dir = mkdtempSync(join(tmpdir(), 'bb-console-'));
  const root = join(dir, 'www');
  const data = join(dir, 'console');
  const key = keyPair();
  const password = 'console test password';
  let cookie = '';

  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    fetch(`${base}/${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-bb-console': '1', cookie, ...headers },
      body: JSON.stringify(body),
    });

  beforeAll(async () => {
    mkdirSync(join(root, 'mirror'), { recursive: true });
    mkdirSync(join(root, 'policy'), { recursive: true });
    const files = { 'Blackbear-1.2.0-win-x64.zip': 'zip', 'Blackbear-1.2.0-x64.msi': 'msi' };
    for (const [n, d] of Object.entries(files)) writeFileSync(join(root, 'mirror', n), d);
    writeFileSync(
      join(root, 'mirror', 'SHA256SUMS.txt'),
      Object.entries(files)
        .map(([n, d]) => `${sha(d)}  ${n}`)
        .join('\n'),
    );
    writeFileSync(join(root, 'mirror', 'latest.txt'), '1.2.0\n');
    writeFileSync(join(root, 'mirror', 'secret.pem'), 'x');
    writeFileSync(
      join(root, 'mirror', 'get.ps1'),
      "$policyBase = 'https://files.corp/bb/policy'\n",
    );
    const { key: k } = await importPrivateKey(key.pem);
    const v1 = await signPolicy(
      { schemaVersion: 3, tools: { allowed: ['read_file'] } },
      { key: k, kid: 'corp', version: 1, expires: '2099-01-01' },
    );
    writeFileSync(join(root, 'policy', 'policy.json'), JSON.stringify(v1));
    writeFileSync(
      join(root, 'policy', 'policy-signing.json'),
      JSON.stringify({
        ...key.signing,
        remote: { url: 'https://files.corp/bb/policy/policy.json', refreshMinutes: 60 },
      }),
    );
    const log = join(dir, 'access.log');
    writeFileSync(
      log,
      `${new Date().toISOString()} 10.0.0.5 GET /bb/mirror/Blackbear-1.2.0-x64.msi 200 3\n`,
    );
    await setUser(join(data, 'users.json'), 'admin', password);
    server = await start({
      root,
      data,
      publicUrl: 'https://files.corp/bb',
      logs: [log],
      port: 0,
      host: '127.0.0.1',
      blackbear: existsSync(bundle) ? bundle : false,
    });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => {
    server.close();
  });

  it('shows the public page and status to anyone', async () => {
    const page = await fetch(`${base}/`);
    expect(page.status).toBe(200);
    expect(page.headers.get('content-security-policy')).toContain("script-src 'self'");
    expect(page.headers.get('x-frame-options')).toBe('DENY');
    const s = await json(fetch(`${base}/api/status`));
    expect(s.mirror.latest).toBe('1.2.0');
    expect(s.mirror.files.map((f: { name: string }) => f.name)).not.toContain('secret.pem');
    expect(s.mirror.installsPolicy).toBe('https://files.corp/bb/policy');
    expect(s.policy.version).toBe(1);
    expect(s.policy.verified).toBe(true);
    expect(s.policy.summary.tools).toEqual(['read_file']);
    expect(s.stats.downloads['Blackbear-1.2.0-x64.msi']).toBe(1);
    expect(JSON.stringify(s)).not.toContain('10.0.0.5');
    expect((await fetch(`${base}/console.css`)).headers.get('content-type')).toContain('text/css');
    expect((await fetch(`${base}/../policy/policy.json`)).status).toBe(404);
  });

  it('keeps the admin side behind a login', async () => {
    const admin = await fetch(`${base}/admin`, { redirect: 'manual' });
    expect(admin.status).toBe(303);
    expect((await fetch(`${base}/api/admin/policy`)).status).toBe(401);
    // Changes need the console's header, JSON and the same origin.
    const plain = await fetch(`${base}/api/login`, { method: 'POST', body: 'user=admin' });
    expect(plain.status).toBe(403);
    expect(
      (await post('api/login', { user: 'admin', password }, { origin: 'https://evil.example' }))
        .status,
    ).toBe(403);
    expect((await post('api/login', { user: 'admin', password: 'wrong wrong wrong' })).status).toBe(
      401,
    );
    const ok = await post('api/login', { user: 'admin', password });
    expect(ok.status).toBe(200);
    const setCookie = ok.headers.get('set-cookie') ?? '';
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('SameSite=Strict');
    cookie = setCookie.split(';')[0] ?? '';
    const me = await json(fetch(`${base}/api/me`, { headers: { cookie } }));
    expect(me.user).toBe('admin');
    expect((await fetch(`${base}/admin`, { headers: { cookie } })).status).toBe(200);
    const audit = readFileSync(join(data, 'audit.log'), 'utf8');
    expect(audit).toContain('admin login failed');
    expect(audit).toContain('admin login ok');
    expect(audit).not.toContain(password);
  });

  it('publishes a policy signed with the served keys only', async () => {
    const p = await json(fetch(`${base}/api/admin/policy`, { headers: { cookie } }));
    expect(p.nextVersion).toBe(2);
    expect(p.policy.tools.allowed).toEqual(['read_file']);
    const t = await json(fetch(`${base}/api/admin/templates`, { headers: { cookie } }));
    expect(t.policies.length).toBeGreaterThan(0);
    expect(t.configs.length).toBeGreaterThan(0);

    const { key: k } = await importPrivateKey(key.pem);
    const v2 = await signPolicy(
      { schemaVersion: 3, tools: { allowed: ['read_file', 'list_dir'] } },
      { key: k, kid: 'corp', version: 2, expires: '2099-01-01' },
    );
    const r = await post('api/admin/policy/publish', { signed: v2 });
    const body = await json(r);
    expect(r.status, body.error).toBe(200);
    // Server paths are not shown to the browser.
    expect(body.lines.join('\n')).toContain('BB_ROOT');
    expect(body.lines.join('\n')).not.toContain(root);
    const s = await json(fetch(`${base}/api/status`));
    expect(s.policy.version).toBe(2);

    // Another key is refused, even with its own public key file attached.
    const other = keyPair();
    const { key: k2 } = await importPrivateKey(other.pem);
    const v3 = await signPolicy(
      { schemaVersion: 3 },
      { key: k2, kid: 'corp', version: 3, expires: '2099-01-01' },
    );
    const refused = await post('api/admin/policy/publish', { signed: v3, signing: other.signing });
    expect(refused.status).toBe(400);
    expect((await json(refused)).error).toContain('공개 키로 서명이 확인되지 않습니다');
    // A lower version is refused too.
    expect((await post('api/admin/policy/publish', { signed: v2 })).status).toBe(400);
    expect(readFileSync(join(data, 'audit.log'), 'utf8')).toContain('publish version=2 kid=corp');
  });

  it.skipIf(!existsSync(bundle))('checks policies and settings with Blackbear', async () => {
    const good = await json(post('api/admin/policy/check', { policy: { schemaVersion: 3 } }));
    expect(good.ok).toBe(true);
    const bad = await json(
      post('api/admin/policy/check', { policy: { schemaVersion: 3, nope: 1 } }),
    );
    expect(bad.ok).toBe(false);
    expect(bad.output).toContain('nope');
    expect(bad.output).not.toContain(tmpdir());
    const cfg = await json(post('api/admin/config/check', { config: { agent: { mode: 'auto' } } }));
    expect(cfg.ok).toBe(true);
  });

  it('logs out, and refuses a data folder inside the served folder', async () => {
    await post('api/logout', {});
    expect((await fetch(`${base}/api/admin/policy`, { headers: { cookie } })).status).toBe(401);
    expect(() => parseArgs(['--root', root, '--data', join(root, 'console')])).toThrow(
      '밖에 두세요',
    );
    expect(() => parseArgs(['--root', root, '--data', root])).toThrow('밖에 두세요');
    expect(parseArgs(['--root', root, '--data', data, '--log', 'a', '--log', 'b']).logs).toEqual([
      'a',
      'b',
    ]);
  });
});
