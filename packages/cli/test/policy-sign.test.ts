// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { main } from '../src/main.js';
import type { Io } from '@blackbear/engine';

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'blackbear-sign-'));
});

function capture() {
  let out = '';
  let err = '';
  const io: Io = {
    stdout: { write: (t: string) => (out += t) },
    stderr: { write: (t: string) => (err += t) },
    stdinIsTty: false,
    env: { BLACKBEAR_HOME: home },
    cwd: home,
  };
  return { io, out: () => out, err: () => err };
}

const POLICY = {
  schemaVersion: 3,
  network: { model: { allow: [{ url: 'http://10.0.0.5:8000/v1' }] } },
  modelProfiles: { '*': {} },
  tools: { allowed: ['current_time'] },
};

describe('signed policy commands (ADR 0012)', () => {
  it('makes a key, signs a policy and applies it; a changed file means default deny', async () => {
    const admin = join(home, 'admin');
    mkdirSync(admin);
    writeFileSync(join(admin, 'policy.src.json'), JSON.stringify(POLICY));

    const keygen = capture();
    expect(await main(['policy', 'keygen', admin, 'corp-1'], keygen.io)).toBe(0);
    expect(keygen.out()).toContain('corp-1.private.pem');
    // Never overwrites a key.
    expect(await main(['policy', 'keygen', admin, 'corp-1'], capture().io)).toBe(1);
    // A folder that does not exist yet is created.
    expect(
      await main(['policy', 'keygen', join(home, 'new', 'keys'), 'corp-2'], capture().io),
    ).toBe(0);
    expect(existsSync(join(home, 'new', 'keys', 'corp-2.private.pem'))).toBe(true);

    const sign = capture();
    expect(
      await main(
        [
          'policy',
          'sign',
          join(admin, 'policy.src.json'),
          join(admin, 'corp-1.private.pem'),
          'corp-1',
          '3',
          '2099-12-31',
        ],
        sign.io,
      ),
    ).toBe(0);
    const signed = readFileSync(join(admin, 'policy.src.signed.json'), 'utf8');
    // Deployed as policy.json next to policy-signing.json (the private key stays out of it).
    const deployed = join(home, 'deploy');
    mkdirSync(deployed);
    writeFileSync(join(deployed, 'policy.json'), signed);
    writeFileSync(
      join(deployed, 'policy-signing.json'),
      readFileSync(join(admin, 'policy-signing.json')),
    );
    const deps = { systemPolicyPath: join(deployed, 'policy.json') };

    const show = capture();
    expect(await main(['policy', 'show'], show.io, deps)).toBe(0);
    expect(show.out()).toMatch(/서명: 서명 확인됨 · 키 corp-1 · 정책 버전 3/);
    expect(show.out()).toContain('http://10.0.0.5:8000/v1');

    // Someone edits the signed file: nothing is allowed any more.
    const jws = JSON.parse(signed) as { payload: string };
    const body = JSON.parse(Buffer.from(jws.payload, 'base64url').toString('utf8')) as {
      policy: { tools: { allowed: string[] } };
    };
    body.policy.tools.allowed.push('run_command');
    jws.payload = Buffer.from(JSON.stringify(body)).toString('base64url');
    writeFileSync(join(deployed, 'policy.json'), JSON.stringify(jws));
    const tampered = capture();
    await main(['policy', 'show'], tampered.io, deps);
    expect(tampered.out()).toContain('서명이 일치하지 않습니다');
    expect(tampered.out()).not.toContain('http://10.0.0.5:8000/v1');

    // An invalid policy is not signed.
    writeFileSync(join(admin, 'bad.json'), JSON.stringify({ schemaVersion: 3, nope: 1 }));
    const bad = capture();
    expect(
      await main(
        [
          'policy',
          'sign',
          join(admin, 'bad.json'),
          join(admin, 'corp-1.private.pem'),
          'corp-1',
          '4',
          '2099-12-31',
        ],
        bad.io,
      ),
    ).toBe(1);
    expect(bad.err()).toContain('유효하지 않아');
  });

  it('audit verify reports an intact chain and a removed record', async () => {
    const deps = { systemPolicyPath: join(home, 'none.json') };
    // Two runs write audit records (policy.loaded at start).
    await main(['ask', '--mock', 'a'], capture().io, deps);
    await main(['ask', '--mock', 'b'], capture().io, deps);
    const ok = capture();
    expect(await main(['audit', 'verify'], ok.io, deps)).toBe(0);
    expect(ok.out()).toContain('체인 이상 없음');

    const dir = join(home, 'logs');
    const name = readdirSync(dir)[0] ?? '';
    const lines = readFileSync(join(dir, name), 'utf8').trimEnd().split('\n');
    // A record in the middle (deleting the very first one looks like retention removing old files).
    const audits = lines.flatMap((l, i) => (l.includes('"category":"security"') ? [i] : []));
    lines.splice(audits[1] ?? 0, 1);
    writeFileSync(join(dir, name), `${lines.join('\n')}\n`);
    const broken = capture();
    expect(await main(['audit', 'verify'], broken.io, deps)).toBe(1);
    expect(broken.out()).toContain('앞 기록이 빠짐');
  });
});
