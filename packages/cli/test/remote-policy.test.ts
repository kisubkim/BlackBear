// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { SIGNING_FILE, generateSigningKey, signPolicy } from '@blackbear/policy';
import { main } from '../src/main.js';
import type { Io } from '@blackbear/engine';

const key = generateSigningKey();
const signed = (version: number, host: string) =>
  JSON.stringify(
    signPolicy(
      {
        schemaVersion: 3,
        network: { model: { allow: [{ url: `http://${host}:8000/v1` }] } },
        modelProfiles: { '*': {} },
      },
      key.privateKeyPem,
      {
        kid: 'corp',
        policyVersion: version,
        issuedAt: new Date(Date.now() - 86_400_000),
        expiresAt: new Date(Date.now() + 30 * 86_400_000),
      },
    ),
  );

let served = '';
let requests = 0;
let server: Server;
let url: string;
beforeAll(async () => {
  server = createServer((_req, res) => {
    requests++;
    res.writeHead(served ? 200 : 404).end(served);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  url = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}/policy.json`;
});
afterAll(() => server.close());

let home: string;
let policyPath: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'blackbear-remote-cli-'));
  const admin = join(home, 'admin');
  mkdirSync(admin);
  policyPath = join(admin, 'policy.json');
  writeFileSync(policyPath, signed(1, '10.0.0.1'));
  writeFileSync(
    join(admin, SIGNING_FILE),
    JSON.stringify({
      keys: [{ kid: 'corp', publicKey: key.publicKey }],
      remote: { url, refreshMinutes: 60 },
    }),
  );
  served = '';
  requests = 0;
});

async function run(argv: string[]) {
  let out = '';
  const io: Io = {
    stdout: { write: (t: string) => (out += t) },
    stderr: { write: (t: string) => (out += t) },
    stdinIsTty: false,
    env: { BLACKBEAR_HOME: home },
    cwd: home,
  };
  const code = await main(argv, io, { systemPolicyPath: policyPath });
  return { code, out };
}

describe('policy server from the CLI (ADR 0016)', () => {
  it('pulls on demand and on start when due, then waits for the interval', async () => {
    served = signed(2, '10.0.0.2');
    const pulled = await run(['policy', 'pull']);
    expect(pulled.code).toBe(0);
    expect(pulled.out).toContain('정책 버전 2');
    expect(pulled.out).toContain('정책 서버 사본');
    expect(pulled.out).toContain('10.0.0.2');

    // Within the interval the server is not asked again.
    served = signed(3, '10.0.0.3');
    const shown = await run(['policy', 'show']);
    expect(requests).toBe(1);
    expect(shown.out).toContain('10.0.0.2');
    // The audit log names versions only, not the address.
    const logs = readFileSync(join(home, 'logs', readdirOne(join(home, 'logs'))), 'utf8');
    expect(logs).toContain('security.policy.remote_fetched');
    expect(logs).not.toContain('127.0.0.1');
  });

  it('starts with the policy folder when the server has nothing', async () => {
    const shown = await run(['policy', 'show']);
    expect(requests).toBe(1);
    expect(shown.out).toContain('10.0.0.1');
    const pulled = await run(['policy', 'pull']);
    expect(pulled.code).toBe(1);
    expect(pulled.out).toContain('정책이 없습니다');
  });
});

function readdirOne(dir: string): string {
  const file = readdirSync(dir).find((f) => f.endsWith('.log'));
  if (!file) throw new Error('no log file');
  return file;
}
