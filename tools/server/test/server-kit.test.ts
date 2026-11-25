// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { spawn, spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseArgs, resolveRequest, start } from '../serve.mjs';
import { autoSign, fillMirror, newestVersion } from '../make-mirror.mjs';
import { publish, readSigned } from '../publish-policy.mjs';
import { checkMirror, checkPolicy } from '../check-server.mjs';
import { daysLater, pickKey, prepare } from '../prepare-policy.mjs';

const kit = join(__dirname, '..');
const sha = (data: string | Buffer): string => createHash('sha256').update(data).digest('hex');

/** A signed policy like `blackbear policy sign` makes, and the matching signing file. */
function signedPolicy(version: number, expiresAt: string, key = generateKeyPairSync('ed25519')) {
  const b64 = (b: Buffer): string => b.toString('base64url');
  const header = b64(Buffer.from(JSON.stringify({ alg: 'EdDSA', kid: 'corp' })));
  const payload = b64(
    Buffer.from(
      JSON.stringify({
        policyVersion: version,
        issuedAt: '2026-01-01T00:00:00.000Z',
        expiresAt,
        policy: { schemaVersion: 3 },
      }),
    ),
  );
  const signature = b64(sign(null, Buffer.from(`${header}.${payload}`), key.privateKey));
  const signing = {
    keys: [{ kid: 'corp', publicKey: String(key.publicKey.export({ format: 'jwk' }).x) }],
  };
  return { text: JSON.stringify({ protected: header, payload, signature }), signing, key };
}

describe('serve.mjs rules', () => {
  const root = mkdtempSync(join(tmpdir(), 'bb-serve-'));
  mkdirSync(join(root, 'mirror'));
  mkdirSync(join(root, 'policy'));
  mkdirSync(join(root, '.git'));
  writeFileSync(join(root, 'mirror', 'latest.txt'), '1.2.3\n');
  writeFileSync(join(root, 'mirror', 'Blackbear-1.2.3-win-x64.zip'), 'zip');
  writeFileSync(join(root, 'policy', 'policy.json'), '{}');
  writeFileSync(join(root, 'policy', 'corp.private.pem'), 'SECRET KEY');
  writeFileSync(join(root, 'policy', 'policy.json.previous'), '{}');
  writeFileSync(join(root, 'web.config'), '<configuration/>');
  writeFileSync(join(root, '.git', 'config'), 'x');
  const outside = mkdtempSync(join(tmpdir(), 'bb-outside-'));
  writeFileSync(join(outside, 'secret.txt'), 'outside');

  it('maps only files below the root, under the prefix', () => {
    const r = (p: string) => resolveRequest(root, '/blackbear', p)?.name ?? null;
    expect(r('/blackbear/mirror/latest.txt')).toBe('latest.txt');
    expect(r('/blackbear/mirror/latest.txt?x=1')).toBe('latest.txt');
    expect(r('/mirror/latest.txt')).toBeNull(); // outside the prefix
    expect(r('/blackbear/mirror/')).toBeNull(); // folders: no listing
    expect(r('/blackbear/')).toBeNull();
    expect(r('/blackbear/../x')).toBeNull();
    expect(r('/blackbear/mirror/%2e%2e/%2e%2e/etc/passwd')).toBeNull();
    expect(r('/blackbear/mirror%5C..%5Clatest.txt')).toBeNull();
    expect(r('/blackbear/%00')).toBeNull();
    expect(r('/blackbear/policy/corp.private.pem')).toBeNull(); // key material
    expect(r('/blackbear/policy/policy.json.previous')).toBeNull();
    expect(r('/blackbear/web.config')).toBeNull();
    expect(r('/blackbear/.git/config')).toBeNull(); // hidden
    expect(r('/blackbear/%E0%A4%A')).toBeNull(); // bad encoding
  });

  it.skipIf(process.platform === 'win32')('does not follow a link out of the root', () => {
    symlinkSync(join(outside, 'secret.txt'), join(root, 'mirror', 'link.txt'));
    expect(resolveRequest(root, '', '/mirror/link.txt')).toBeNull();
  });

  it('checks its arguments', () => {
    expect(parseArgs(['--root', root, '--prefix', 'blackbear/'])).toMatchObject({
      prefix: '/blackbear',
      port: 8080,
    });
    expect(() => parseArgs([])).toThrow('--root');
    expect(() => parseArgs(['--root', root, '--port', '70000'])).toThrow('--port');
    expect(() => parseArgs(['--root', root, '--cert', 'a'])).toThrow('--key');
    expect(() => parseArgs(['--root', root, '--pfx', 'a', '--cert', 'b', '--key', 'c'])).toThrow();
    expect(() => parseArgs(['--root', root, '--nope', '1'])).toThrow('알 수 없는 인자');
  });

  describe('over HTTP', () => {
    let server: Server;
    let base: string;
    beforeAll(async () => {
      server = (await start({ root, port: 0, host: '127.0.0.1', prefix: '/blackbear' })) as Server;
      base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/blackbear`;
    });
    afterAll(() => {
      server.close();
    });

    it('serves files with types and cache rules, refuses the rest without redirects', async () => {
      const latest = await fetch(`${base}/mirror/latest.txt`);
      expect(latest.status).toBe(200);
      expect(latest.headers.get('content-type')).toBe('text/plain; charset=utf-8');
      expect(latest.headers.get('cache-control')).toBe('no-cache');
      expect(await latest.text()).toBe('1.2.3\n');
      const zip = await fetch(`${base}/mirror/Blackbear-1.2.3-win-x64.zip`);
      expect(zip.headers.get('content-type')).toBe('application/zip');
      expect(zip.headers.get('cache-control')).toContain('max-age');
      const again = await fetch(`${base}/mirror/latest.txt`, {
        headers: { 'if-none-match': latest.headers.get('etag') ?? '' },
      });
      expect(again.status).toBe(304);
      const head = await fetch(`${base}/policy/policy.json`, { method: 'HEAD' });
      expect(head.status).toBe(200);
      expect(head.headers.get('content-type')).toBe('application/json; charset=utf-8');
      for (const path of ['/mirror/', '/policy/corp.private.pem', '/web.config', '/nope']) {
        const r = await fetch(`${base}${path}`, { redirect: 'manual' });
        expect(r.status, path).toBe(404);
      }
      const bare = await fetch(base, { redirect: 'manual' });
      expect(bare.status).toBe(404); // never a redirect to the folder
      const post = await fetch(`${base}/mirror/latest.txt`, { method: 'POST', body: 'x' });
      expect(post.status).toBe(405);
      expect(post.headers.get('allow')).toBe('GET, HEAD');
    });
  });
});

describe('make-mirror.mjs', () => {
  function release(version: string, extra: Record<string, string> = {}) {
    const dir = mkdtempSync(join(tmpdir(), 'bb-release-'));
    const files: Record<string, string> = {
      [`Blackbear-${version}-win-x64.zip`]: `win ${version}`,
      [`Blackbear-${version}-linux-x64.tar.gz`]: `linux ${version}`,
      [`Blackbear-${version}-x64.msi`]: `msi ${version}`,
      ...extra,
    };
    for (const [name, data] of Object.entries(files)) writeFileSync(join(dir, name), data);
    writeFileSync(
      join(dir, 'SHA256SUMS.txt'),
      `${Object.entries(files)
        .map(([name, data]) => `${sha(data)}  ${name}`)
        .join('\n')}\n`,
    );
    return dir;
  }
  const templates = {
    ps1: readFileSync(join(kit, '..', '..', 'install', 'get.ps1'), 'utf8'),
    sh: readFileSync(join(kit, '..', '..', 'install', 'get.sh'), 'utf8'),
  };

  it('copies a checked version, keeps older ones and points the installers at the mirror', () => {
    const out = mkdtempSync(join(tmpdir(), 'bb-mirror-'));
    const url = 'https://files.corp.local/blackbear/mirror';
    fillMirror({ release: release('1.0.0'), version: '1.0.0', url, folder: out, templates });
    const r2 = release('1.1.0');
    expect(newestVersion(r2)).toBe('1.1.0');
    const result = fillMirror({ release: r2, version: '1.1.0', url, folder: out, templates });
    expect(result.files).toContain('Blackbear-1.1.0-x64.msi');
    expect(readFileSync(join(out, 'latest.txt'), 'utf8')).toBe('1.1.0\n');
    const sums = readFileSync(join(out, 'SHA256SUMS.txt'), 'utf8');
    expect(sums).toContain('Blackbear-1.0.0-win-x64.zip');
    expect(sums).toContain('Blackbear-1.1.0-linux-x64.tar.gz');
    expect(readFileSync(join(out, 'get.ps1'), 'utf8')).toContain(`$mirror = '${url}'`);
    expect(readFileSync(join(out, 'get.sh'), 'utf8')).toContain(`MIRROR='${url}'`);
    expect(existsSync(join(out, 'Blackbear-1.0.0-win-x64.zip'))).toBe(true);
    // Without --policy-url the installers install no policy.
    expect(readFileSync(join(out, 'get.ps1'), 'utf8')).toContain("$policyBase = ''");
    expect(readFileSync(join(out, 'get.sh'), 'utf8')).toContain("POLICY_BASE=''");
  });

  it('points the installers at the policy server when given', () => {
    const out = mkdtempSync(join(tmpdir(), 'bb-mirror-'));
    const policyUrl = 'https://files.corp.local/blackbear/policy/';
    const result = fillMirror({
      release: release('1.2.0'),
      version: '1.2.0',
      url: 'https://files.corp.local/blackbear/mirror',
      policyUrl,
      folder: out,
      templates,
    });
    expect(result.policyUrl).toBe('https://files.corp.local/blackbear/policy');
    expect(readFileSync(join(out, 'get.ps1'), 'utf8')).toContain(
      "$policyBase = 'https://files.corp.local/blackbear/policy'",
    );
    expect(readFileSync(join(out, 'get.sh'), 'utf8')).toContain(
      "POLICY_BASE='https://files.corp.local/blackbear/policy'",
    );
    expect(() =>
      fillMirror({
        release: release('1.2.0'),
        version: '1.2.0',
        url: 'https://x.corp/m',
        policyUrl: "https://x.corp/p';calc",
        folder: out,
        templates,
      }),
    ).toThrow();
  });

  it('refuses files that do not match the release checksums', () => {
    const dir = release('2.0.0');
    writeFileSync(join(dir, 'Blackbear-2.0.0-win-x64.zip'), 'tampered');
    expect(() =>
      fillMirror({
        release: dir,
        version: '2.0.0',
        url: 'https://x.corp/m',
        folder: mkdtempSync(join(tmpdir(), 'bb-mirror-')),
        templates,
      }),
    ).toThrow('체크섬이 맞지 않습니다');
  });
});

describe('publish-policy.mjs', () => {
  const later = '2099-01-01T00:00:00.000Z';

  it('publishes signed policies with a higher version only, checking the signature', () => {
    const dir = mkdtempSync(join(tmpdir(), 'bb-policy-'));
    const folder = join(dir, 'policy');
    const v1 = signedPolicy(1, later);
    writeFileSync(join(dir, 'v1.json'), v1.text);
    writeFileSync(join(dir, 'signing.json'), JSON.stringify(v1.signing));
    const out = publish({
      source: join(dir, 'v1.json'),
      folder,
      signing: join(dir, 'signing.json'),
    });
    expect(out[0]).toContain('버전 1');
    expect(out).toContain('서명 확인: 키 corp');
    expect(readSigned(readFileSync(join(folder, 'policy.json'), 'utf8')).version).toBe(1);
    // The public keys are published too, for the one-line installers.
    expect(JSON.parse(readFileSync(join(folder, 'policy-signing.json'), 'utf8'))).toEqual(
      v1.signing,
    );
    expect(out.join('\n')).toContain('remote.url 이 없어');

    // Same version: refused unless forced. Lower: always refused.
    expect(() => publish({ source: join(dir, 'v1.json'), folder })).toThrow('같은 버전');
    expect(() => publish({ source: join(dir, 'v1.json'), folder, force: true })).not.toThrow();
    const v2 = signedPolicy(2, later, v1.key);
    writeFileSync(join(dir, 'v2.json'), v2.text);
    publish({ source: join(dir, 'v2.json'), folder, signing: join(dir, 'signing.json') });
    expect(existsSync(join(folder, 'policy.json.previous'))).toBe(true);
    expect(() => publish({ source: join(dir, 'v1.json'), folder, force: true })).toThrow(
      '낮습니다',
    );

    // Another key, a plain policy, an expired one.
    const other = signedPolicy(3, later);
    writeFileSync(join(dir, 'other.json'), other.text);
    expect(() =>
      publish({ source: join(dir, 'other.json'), folder, signing: join(dir, 'signing.json') }),
    ).toThrow('서명이 공개 키와 맞지 않습니다');
    writeFileSync(join(dir, 'plain.json'), JSON.stringify({ schemaVersion: 3 }));
    expect(() => publish({ source: join(dir, 'plain.json'), folder })).toThrow(
      '서명된 정책이 아닙니다',
    );
    const old = signedPolicy(9, '2020-01-01T00:00:00.000Z');
    writeFileSync(join(dir, 'old.json'), old.text);
    expect(() => publish({ source: join(dir, 'old.json'), folder })).toThrow('만료');
    expect(readSigned(readFileSync(join(folder, 'policy.json'), 'utf8')).version).toBe(2);
  });
});

// The real program checks and signs; built by `npm run bundle`.
const bundle = join(kit, '..', '..', 'dist', 'release', 'blackbear.mjs');

describe('prepare-policy.mjs', () => {
  it('picks the only key with a private key file, or the one named', () => {
    const dir = mkdtempSync(join(tmpdir(), 'bb-keys-'));
    const signing = { keys: [{ kid: 'old' }, { kid: 'new' }] };
    expect(() => pickKey(dir, signing)).toThrow('keygen');
    writeFileSync(join(dir, 'new.private.pem'), 'x');
    expect(pickKey(dir, signing).kid).toBe('new');
    writeFileSync(join(dir, 'old.private.pem'), 'x');
    expect(() => pickKey(dir, signing)).toThrow('--kid');
    expect(pickKey(dir, signing, 'old').kid).toBe('old');
    expect(daysLater(new Date('2026-01-01T00:00:00Z'), 31)).toBe('2026-02-01');
  });

  it.skipIf(!existsSync(bundle))(
    'checks, signs and writes the deploy folder with the next version',
    async () => {
      const bb = { node: process.execPath, mjs: bundle };
      const dir = mkdtempSync(join(tmpdir(), 'bb-prepare-'));
      const keys = join(dir, 'keys');
      const keygen = spawnSync(process.execPath, [bundle, 'policy', 'keygen', keys, 'corp-2026'], {
        encoding: 'utf8',
      });
      expect(keygen.status).toBe(0);
      const policy = join(dir, 'policy.json');
      writeFileSync(
        policy,
        readFileSync(join(kit, '..', '..', 'examples', 'admin-policy.example.json')),
      );
      const out = join(dir, 'deploy');
      const url = 'https://files.corp.local/blackbear/policy/policy.json';
      const served = (version: number | null) => async () => ({ version, note: null });
      // The mirror the admin PC reads to sign the release list (ADR 0028); none at first.
      let mirrorFiles: Record<string, string> = {};
      const mirrorFetch = (async (input: string | URL) => {
        const name = String(input).split('/').pop() ?? '';
        const body = mirrorFiles[name];
        return new Response(body ?? '', { status: body === undefined ? 404 : 200 });
      }) as typeof fetch;

      const first = await prepare({
        policy,
        keys,
        url,
        out,
        bb,
        fetchMirror: mirrorFetch,
        lookup: served(0),
      });
      // No mirror yet: no release list, and it says so.
      expect(first.join('\n')).toContain('release.json 없음');
      expect(first.join('\n')).toContain('정책 버전: 1');
      const signed = readSigned(readFileSync(join(out, 'policy.json'), 'utf8'));
      expect(signed.version).toBe(1);
      expect(signed.kid).toBe('corp-2026');
      const deploySigning = JSON.parse(readFileSync(join(out, 'policy-signing.json'), 'utf8'));
      expect(deploySigning.remote).toEqual({ url, refreshMinutes: 60 });
      // PCs check the kit's mirror next to policy/ for new versions (ADR 0028).
      expect(deploySigning.updates).toEqual({
        source: 'https://files.corp.local/blackbear/mirror',
      });
      // The key folder is left as it was, and no private key reaches the deploy folder.
      expect(JSON.parse(readFileSync(join(keys, 'policy-signing.json'), 'utf8')).remote).toBe(
        undefined,
      );
      expect(readdirSync(out).sort()).toEqual(['policy-signing.json', 'policy.json']);

      // Next time: above the server's version; an explicit version must be higher.
      await prepare({ policy, keys, url, out, bb, fetchMirror: mirrorFetch, lookup: served(4) });
      expect(readSigned(readFileSync(join(out, 'policy.json'), 'utf8')).version).toBe(5);
      await expect(
        prepare({
          policy,
          keys,
          url,
          out,
          bb,
          version: 5,
          fetchMirror: mirrorFetch,
          lookup: served(4),
        }),
      ).rejects.toThrow('커야 합니다');

      // Published straight to a policy server folder.
      const server = join(dir, 'www', 'policy');
      const lines = await prepare({
        policy,
        keys,
        url,
        out,
        bb,
        fetchMirror: mirrorFetch,
        lookup: served(5),
        publishTo: server,
      });
      expect(lines.join('\n')).toContain('정책 서버에 올림');
      expect(readSigned(readFileSync(join(server, 'policy.json'), 'utf8')).version).toBe(6);
      expect(existsSync(join(server, 'policy-signing.json'))).toBe(true);
      expect(existsSync(join(server, 'config.json'))).toBe(false);

      // The users' starting config next to the policy goes along, plain (ADR 0027).
      const userConfig = '{ "agent": { "mode": "plan" } }\n';
      writeFileSync(join(dir, 'config.json'), userConfig);
      const withConfig = await prepare({
        policy,
        keys,
        url,
        out,
        bb,
        fetchMirror: mirrorFetch,
        lookup: served(6),
        publishTo: server,
      });
      expect(withConfig.join('\n')).toContain('사용자 기본 설정 확인');
      // A mirror folder next to it: its release list is signed with the same key (ADR 0028).
      const mirrorDir = join(dir, 'www', 'mirror');
      mkdirSync(mirrorDir, { recursive: true });
      writeFileSync(join(mirrorDir, 'latest.txt'), '9.9.9\n');
      writeFileSync(
        join(mirrorDir, 'SHA256SUMS.txt'),
        `${'a'.repeat(64)}  Blackbear-9.9.9-win-x64.zip\n`,
      );
      const signedRelease = await prepare({
        policy,
        keys,
        url,
        out,
        bb,
        fetchMirror: mirrorFetch,
        lookup: served(7),
        mirrorFolder: mirrorDir,
        releaseState: join(dir, 'state', 'release-signing.json'),
      });
      expect(signedRelease.join('\n')).toContain('자동 업데이트');
      const release = JSON.parse(readFileSync(join(mirrorDir, 'release.json'), 'utf8'));
      expect(typeof release.signature).toBe('string');
      // Later, make-mirror signs a new version by itself with the remembered key.
      expect(JSON.parse(readFileSync(join(dir, 'state', 'release-signing.json'), 'utf8'))).toEqual({
        keys,
        kid: 'corp-2026',
        days: 180,
      });
      writeFileSync(join(mirrorDir, 'latest.txt'), '9.9.10\n');
      writeFileSync(
        join(mirrorDir, 'SHA256SUMS.txt'),
        `${'b'.repeat(64)}  Blackbear-9.9.10-win-x64.zip\n`,
      );
      const note = autoSign(mirrorDir, { state: join(dir, 'state', 'release-signing.json'), bb });
      expect(note).toContain('서명했습니다');
      expect(readFileSync(join(mirrorDir, 'release.json'), 'utf8')).not.toBe(
        JSON.stringify(release),
      );
      // Without a key on the server: fine while the list matches the mirror, a warning once it is behind.
      expect(autoSign(mirrorDir, { state: join(dir, 'nothing.json'), bb })).toContain('서명됨');
      writeFileSync(join(mirrorDir, 'latest.txt'), '9.9.11\n');
      expect(autoSign(mirrorDir, { state: join(dir, 'nothing.json'), bb })).toContain(
        '예전 버전(9.9.10)',
      );
      writeFileSync(join(mirrorDir, 'latest.txt'), '9.9.10\n');
      expect(readdirSync(out).sort()).toEqual([
        'config.json',
        'policy-signing.json',
        'policy.json',
      ]);
      expect(readFileSync(join(server, 'config.json'), 'utf8')).toBe(userConfig);
      // An invalid one stops before anything is signed.
      writeFileSync(join(dir, 'config.json'), '{ "agent": { "mode": "flying" } }');
      await expect(
        prepare({ policy, keys, url, out, bb, fetchMirror: mirrorFetch, lookup: served(7) }),
      ).rejects.toThrow('기본 설정(config.json)이 유효하지 않습니다');
      rmSync(join(dir, 'config.json'));

      // Company skills next to the policy go along as skills.zip (ADR 0029).
      mkdirSync(join(dir, 'skills', 'review'), { recursive: true });
      writeFileSync(
        join(dir, 'skills', 'review', 'SKILL.md'),
        '---\nname: review\ndescription: 리뷰 기준\n---\n본문\n',
      );
      const withSkills = await prepare({
        policy,
        keys,
        url,
        out,
        bb,
        fetchMirror: mirrorFetch,
        lookup: served(8),
        publishTo: server,
      });
      expect(withSkills.join('\n')).toContain('회사 스킬 확인: review');
      expect(readFileSync(join(out, 'skills.zip')).subarray(0, 2).toString()).toBe('PK');
      expect(existsSync(join(server, 'skills.zip'))).toBe(true);
      // The signed policy names that zip (ADR 0038), so PCs fetch it when theirs differs.
      const payload = (text: string) =>
        JSON.parse(
          Buffer.from((JSON.parse(text) as { payload: string }).payload, 'base64url').toString(
            'utf8',
          ),
        ) as { policy: { skills?: { zipSha256?: string } } };
      expect(payload(readFileSync(join(out, 'policy.json'), 'utf8')).policy.skills?.zipSha256).toBe(
        createHash('sha256')
          .update(readFileSync(join(out, 'skills.zip')))
          .digest('hex'),
      );
      writeFileSync(join(dir, 'skills', 'review', 'SKILL.md'), '앞부분 없음');
      await expect(
        prepare({ policy, keys, url, out, bb, fetchMirror: mirrorFetch, lookup: served(9) }),
      ).rejects.toThrow('review:');
      rmSync(join(dir, 'skills'), { recursive: true });

      // With a mirror out there, the admin PC signs its release list into the deploy
      // folder, and publishing puts it into the mirror folder next to policy/ (ADR 0028).
      mirrorFiles = {
        'latest.txt': '9.9.10\n',
        'SHA256SUMS.txt': `${'c'.repeat(64)}  Blackbear-9.9.10-win-x64.zip\n`,
      };
      mkdirSync(join(dir, 'www', 'mirror'), { recursive: true });
      writeFileSync(join(dir, 'www', 'mirror', 'latest.txt'), '9.9.10\n');
      const withList = await prepare({
        policy,
        keys,
        url,
        out,
        bb,
        fetchMirror: mirrorFetch,
        lookup: served(9),
        publishTo: server,
      });
      expect(withList.join('\n')).toContain('미러의 버전 9.9.10을 서명한 릴리스 목록');
      expect(withList.join('\n')).toContain('릴리스 목록도 올렸습니다');
      const placed = JSON.parse(readFileSync(join(dir, 'www', 'mirror', 'release.json'), 'utf8'));
      expect(JSON.parse(Buffer.from(placed.payload, 'base64url').toString('utf8')).version).toBe(
        '9.9.10',
      );
      mirrorFiles = {};

      // An invalid policy is not signed.
      writeFileSync(policy, '{"schemaVersion":3,"bogus":true}');
      await expect(
        prepare({ policy, keys, url, out, bb, fetchMirror: mirrorFetch, lookup: served(10) }),
      ).rejects.toThrow('유효하지 않습니다');
      expect(readSigned(readFileSync(join(out, 'policy.json'), 'utf8')).version).toBe(10);
      // A URL that is not the policy file.
      await expect(
        prepare({ policy, keys, url: 'https://files.corp.local/blackbear/policy/', out, bb }),
      ).rejects.toThrow('policy.json 파일 주소');
    },
    60_000,
  );
});

describe('check-server.mjs against serve.mjs', () => {
  let server: Server;
  let base: string;
  const root = mkdtempSync(join(tmpdir(), 'bb-check-'));
  beforeAll(async () => {
    server = (await start({ root, port: 0, host: '127.0.0.1', prefix: '/blackbear' })) as Server;
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/blackbear`;
    const rel = mkdtempSync(join(tmpdir(), 'bb-release-'));
    const files = {
      'Blackbear-3.0.0-win-x64.zip': 'w',
      'Blackbear-3.0.0-linux-x64.tar.gz': 'l',
    };
    for (const [n, d] of Object.entries(files)) writeFileSync(join(rel, n), d);
    writeFileSync(
      join(rel, 'SHA256SUMS.txt'),
      Object.entries(files)
        .map(([n, d]) => `${sha(d)}  ${n}`)
        .join('\n'),
    );
    fillMirror({
      release: rel,
      version: '3.0.0',
      url: `${base}/mirror`,
      policyUrl: `${base}/policy`,
      folder: join(root, 'mirror'),
      templates: {
        ps1: readFileSync(join(kit, '..', '..', 'install', 'get.ps1'), 'utf8'),
        sh: readFileSync(join(kit, '..', '..', 'install', 'get.sh'), 'utf8'),
      },
    });
    mkdirSync(join(root, 'policy'));
    writeFileSync(
      join(root, 'policy', 'policy.json'),
      signedPolicy(4, '2099-01-01T00:00:00.000Z').text,
    );
  });
  afterAll(() => {
    server.close();
  });

  it('passes a good mirror (with checksums) and a signed policy', async () => {
    // Without the public key file the installers cannot install the policy.
    const before = await checkMirror(`${base}/mirror`);
    expect(before.lines.join('\n')).toContain('policy-signing.json(HTTP 404)');
    writeFileSync(join(root, 'policy', 'policy-signing.json'), '{"keys":[]}');
    const mirror = await checkMirror(`${base}/mirror`, { hash: true });
    expect(mirror.lines.join('\n')).toContain('체크섬 일치');
    expect(mirror.lines.join('\n')).toContain('한 줄 설치가 정책도 설치');
    expect(mirror.ok).toBe(true);
    const policy = await checkPolicy(`${base}/policy/policy.json`);
    expect(policy.lines.join('\n')).toContain('버전 4');
    expect(policy.ok).toBe(true);
  });

  it('fails a mirror whose installers point elsewhere and a plain or missing policy', async () => {
    writeFileSync(join(root, 'mirror', 'get.sh'), "MIRROR='https://elsewhere/x'");
    const mirror = await checkMirror(`${base}/mirror`);
    expect(mirror.ok).toBe(false);
    expect(mirror.lines.join('\n')).toContain('get.sh: 다른 주소');
    writeFileSync(join(root, 'policy', 'plain.json'), '{"schemaVersion":3}');
    expect((await checkPolicy(`${base}/policy/plain.json`)).ok).toBe(false);
    expect((await checkPolicy(`${base}/policy/none.json`)).lines.join('\n')).toContain('404');
  });
});

const python = ['python3', 'python'].find(
  (p) => spawnSync(p, ['--version'], { encoding: 'utf8' }).status === 0,
);

describe.skipIf(python === undefined)('serve.py', () => {
  it('follows the same rules as serve.mjs', async () => {
    const root = mkdtempSync(join(tmpdir(), 'bb-py-'));
    mkdirSync(join(root, 'mirror'));
    writeFileSync(join(root, 'mirror', 'latest.txt'), '1.0.0\n');
    writeFileSync(join(root, 'mirror', 'k.key'), 'secret');
    const port = 20000 + Math.floor(Math.random() * 20000);
    const child = spawn(
      python ?? 'python3',
      [
        join(kit, 'serve.py'),
        '--root',
        root,
        '--port',
        String(port),
        '--host',
        '127.0.0.1',
        '--prefix',
        '/bb',
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );
    try {
      const base = `http://127.0.0.1:${port}/bb`;
      let ready = false;
      for (let i = 0; i < 50 && !ready; i++) {
        await new Promise((r) => setTimeout(r, 100));
        ready = await fetch(`${base}/mirror/latest.txt`).then(
          () => true,
          () => false,
        );
      }
      const latest = await fetch(`${base}/mirror/latest.txt`);
      expect(latest.status).toBe(200);
      expect(latest.headers.get('cache-control')).toBe('no-cache');
      expect(await latest.text()).toBe('1.0.0\n');
      for (const path of ['/mirror/', '/mirror/k.key', '/mirror/%2e%2e/x', '/x']) {
        expect((await fetch(`${base}${path}`, { redirect: 'manual' })).status, path).toBe(404);
      }
      expect((await fetch(`${base}/mirror/latest.txt`, { method: 'POST', body: 'x' })).status).toBe(
        405,
      );
    } finally {
      child.kill();
    }
  }, 20_000);
});
