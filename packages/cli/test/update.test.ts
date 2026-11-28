// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { UPDATES_OFF, generateSigningKey } from '@blackbear/policy';
import type { UpdatePolicy } from '@blackbear/policy';
import { Logger, MemorySink } from '@blackbear/telemetry';
import { main } from '../src/main.js';
import { UPDATED_FROM_ENV, installOnStart } from '../src/commands/update.js';
import type { Io } from '@blackbear/engine';
import { cliVersion } from '../src/io.js';
import {
  checkDue,
  checkForUpdate,
  downloadUpdate,
  MSI_MARKER,
  applyUpdate,
  installKind,
  knownUpdate,
  packageName,
  readUpdateState,
} from '../src/update.js';
import type { UpdateContext } from '../src/update.js';

const NEXT = '9.0.0';
const PKG = packageName(NEXT, process.platform) ?? 'Blackbear-9.0.0-linux-x64.tar.gz';
const PKG_DATA = Buffer.from('pretend package');
const sha = (data: Buffer | string): string => createHash('sha256').update(data).digest('hex');

let mirror: string;
let server: Server;
let base: string;
/** Files served at /bb/<name>; "redirect" answers 302. */
const served = new Map<string, Buffer | 'redirect'>();

beforeAll(async () => {
  server = createServer((req, res) => {
    const name = decodeURIComponent((req.url ?? '').replace(/^\/bb\//, ''));
    const body = served.get(name);
    if (body === 'redirect') res.writeHead(302, { location: 'http://example.com/' }).end();
    else if (body) res.writeHead(200).end(body);
    else res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  base = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}/bb`;
});
afterAll(() => server.close());

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'blackbear-update-'));
  mirror = join(home, 'mirror');
  mkdirSync(mirror);
  served.clear();
  served.set('latest.txt', Buffer.from(`${NEXT}\n`));
  served.set('SHA256SUMS.txt', Buffer.from(`${sha(PKG_DATA)}  ${PKG}\n`));
  served.set(PKG, PKG_DATA);
});

function context(policy: Partial<UpdatePolicy> = {}): { ctx: UpdateContext; logs: () => string } {
  const sink = new MemorySink();
  const ctx: UpdateContext = {
    policy: { ...UPDATES_OFF, mode: 'notify', source: base, notify: true, ...policy },
    current: '0.3.1',
    home,
    platform: process.platform,
    fetch,
    logger: new Logger({ level: 'debug', sink }),
  };
  return { ctx, logs: () => JSON.stringify(sink.records) };
}

describe('update check (ADR 0015)', () => {
  it('finds a newer version on the mirror and remembers it', async () => {
    const { ctx, logs } = context();
    expect(checkDue(ctx)).toBe(true);
    const check = await checkForUpdate(ctx);
    expect(check).toMatchObject({ status: 'available', latest: NEXT, target: NEXT, signed: false });
    expect(checkDue(ctx)).toBe(false);
    expect(knownUpdate(ctx)).toBe(NEXT);
    expect(logs()).toContain('security.update.checked');
    // Only versions are logged, never the mirror address.
    expect(logs()).not.toContain('127.0.0.1');
  });

  it('does nothing when off, and never goes back or past a pinned version', async () => {
    expect((await checkForUpdate(context({ mode: 'off', source: null }).ctx)).status).toBe('off');
    served.set('latest.txt', Buffer.from('0.3.0\n'));
    expect((await checkForUpdate(context().ctx)).status).toBe('none');
    served.set('latest.txt', Buffer.from(`${NEXT}\n`));
    expect(await checkForUpdate(context({ version: '0.3.1' }).ctx)).toMatchObject({
      status: 'none',
      target: null,
    });
  });

  it('tells about a version by checksums when the signed list is missing, never as signed (ADR 0028)', async () => {
    const keys = [{ kid: 'corp', publicKey: 'A'.repeat(43) }];
    const check = await checkForUpdate(context({ mode: 'auto', keys }).ctx);
    expect(check).toMatchObject({
      status: 'available',
      target: NEXT,
      signed: false,
      listMissing: true,
    });
    expect(readUpdateState(home).signed).toBe(false);
    // A broken list is still an error, not a fallback.
    served.set('release.json', Buffer.from('{}'));
    expect((await checkForUpdate(context({ mode: 'auto', keys }).ctx)).status).toBe('error');
  });

  it('refuses redirects and reports an unreachable mirror without waiting long', async () => {
    served.set('latest.txt', 'redirect');
    const redirected = await checkForUpdate(context().ctx);
    expect(redirected.status).toBe('error');
    expect(redirected.error).toContain('따르지 않았습니다');
    const down = await checkForUpdate(context({ source: 'http://127.0.0.1:9/bb' }).ctx);
    expect(down.status).toBe('error');
    // A failed check is tried again after 10 minutes, not a whole interval, and says why.
    expect(checkDue(context().ctx)).toBe(false);
    const later = context({ checkIntervalHours: 24 }).ctx;
    later.now = () => new Date(Date.now() + 11 * 60_000);
    expect(checkDue(later)).toBe(true);
    expect(readUpdateState(home).lastError).toBeTruthy();
    // A good check clears the error and waits for the interval again.
    served.set(
      'latest.txt',
      Buffer.from(`${NEXT}
`),
    );
    await checkForUpdate(context().ctx);
    expect(readUpdateState(home).lastError).toBeUndefined();
    expect(checkDue(later)).toBe(false);
  });

  it('downloads only a file whose checksum matches', async () => {
    const { ctx, logs } = context();
    const check = await checkForUpdate(ctx);
    const good = await downloadUpdate(ctx, check);
    expect(good.ok).toBe(true);
    if (good.ok) expect(readFileSync(good.value.file)).toEqual(PKG_DATA);
    served.set(PKG, Buffer.from('changed on the way'));
    const bad = await downloadUpdate(ctx, check);
    expect(bad).toMatchObject({ ok: false });
    expect(logs()).toContain('checksum_mismatch');
  });
});

describe('signed release list', () => {
  it('signs a mirror folder and trusts only that list', async () => {
    const key = generateSigningKey();
    writeFileSync(join(mirror, 'key.pem'), key.privateKeyPem);
    writeFileSync(join(mirror, 'latest.txt'), `${NEXT}\n`);
    writeFileSync(
      join(mirror, 'SHA256SUMS.txt'),
      `${sha(PKG_DATA)}  ${PKG}\n${'b'.repeat(64)}  Blackbear-0.1.0-win-x64.zip\n`,
    );
    let out = '';
    const io: Io = {
      stdout: { write: (t: string) => (out += t) },
      stderr: { write: (t: string) => (out += t) },
      stdinIsTty: false,
      env: { BLACKBEAR_HOME: home },
      cwd: mirror,
    };
    expect(await main(['release', 'sign', '.', 'key.pem', 'corp', '2099-12-31'], io)).toBe(0);
    expect(out).toContain('파일 1개');
    served.set('release.json', readFileSync(join(mirror, 'release.json')));

    const keys = [{ kid: 'corp', publicKey: key.publicKey }];
    const signed = await checkForUpdate(context({ keys }).ctx);
    expect(signed).toMatchObject({ status: 'available', target: NEXT, signed: true });
    // Only the signed list counts: a changed latest.txt or checksum file is ignored.
    served.set('latest.txt', Buffer.from('99.0.0\n'));
    served.set('SHA256SUMS.txt', Buffer.from(`${'c'.repeat(64)}  ${PKG}\n`));
    const again = await checkForUpdate(context({ keys }).ctx);
    expect(again.target).toBe(NEXT);
    expect((await downloadUpdate(context({ keys }).ctx, again)).ok).toBe(true);

    // A list signed by another key is refused.
    const other = [{ kid: 'corp', publicKey: generateSigningKey().publicKey }];
    const refused = await checkForUpdate(context({ keys: other }).ctx);
    expect(refused.status).toBe('error');
    expect(refused.error).toContain('서명이 일치하지 않습니다');
  });
});

describe('blackbear update', () => {
  const policyWith = (updates: unknown): string => {
    const path = join(home, 'policy.json');
    writeFileSync(path, JSON.stringify({ schemaVersion: 3, updates }));
    return path;
  };
  const run = async (argv: string[], deps: Parameters<typeof main>[2]) => {
    let out = '';
    const io: Io = {
      stdout: { write: (t: string) => (out += t) },
      stderr: { write: (t: string) => (out += t) },
      stdinIsTty: false,
      env: { BLACKBEAR_HOME: home },
      cwd: home,
    };
    const code = await main(argv, io, deps);
    return { code, out };
  };

  it('is refused while the admin policy leaves updates off', async () => {
    const result = await run(['update', 'check'], { systemPolicyPath: policyWith({}) });
    expect(result.code).toBe(3);
    expect(result.out).toContain('꺼져 있습니다');
  });

  it('installs into a per-user folder, not into a managed one, and reports open windows', async () => {
    const systemPolicyPath = policyWith({ mode: 'notify', source: base });
    const started: string[][] = [];
    let answer = 'OK';
    const runInstaller = (file: string, args: readonly string[]) => {
      started.push([file, ...args]);
      return Promise.resolve({
        code: answer === 'OK' ? 0 : 3,
        output: `...
${answer}
`,
      });
    };
    // Per-user install: the folder has its own uninstaller.
    const user = join(home, 'app');
    mkdirSync(user);
    writeFileSync(join(user, 'blackbear.mjs'), '');
    writeFileSync(join(user, process.platform === 'win32' ? 'uninstall.ps1' : 'uninstall.sh'), '');
    const result = await run(['update'], {
      systemPolicyPath,
      entry: join(user, 'blackbear.mjs'),
      run: runInstaller,
    });
    expect(result.code).toBe(0);
    expect(result.out).toContain(`새 버전 ${NEXT}`);
    expect(started).toHaveLength(1);
    expect(started[0]?.join(' ')).toContain(user);
    expect(result.out).toContain(`흑곰 ${NEXT}을 설치했습니다`);
    expect(existsSync(join(home, 'updates', NEXT, PKG))).toBe(true);
    expect(readFileSync(join(home, 'updates', 'install.log'), 'utf8')).toContain('OK');

    // Another Blackbear window is open: nothing replaced, the person is told.
    answer = 'BUSY 2';
    const busy = await run(['update'], {
      systemPolicyPath,
      entry: join(user, 'blackbear.mjs'),
      run: runInstaller,
    });
    expect(busy.code).toBe(1);
    expect(busy.out).toContain('다른 흑곰 창 2개');
    started.length = 1;

    // MSI (no uninstaller next to it) and the repository: nothing is started.
    const managed = join(home, 'managed');
    mkdirSync(managed);
    const msi = await run(['update'], {
      systemPolicyPath,
      entry: join(managed, 'blackbear.mjs'),
      run: runInstaller,
    });
    expect(msi.out).toContain('관리자 배포');
    const dev = await run(['update'], { systemPolicyPath, entry: 'bin.js', run: runInstaller });
    expect(dev.out).toContain('개발 실행');
    expect(started).toHaveLength(1);
  });
});

describe('install kind', () => {
  it('tells per-user, managed and development runs apart', () => {
    expect(installKind('/repo/packages/cli/dist/bin.js', 'linux')).toEqual({ kind: 'dev' });
    expect(installKind(join(home, 'blackbear.mjs'), 'linux').kind).toBe('managed');
    writeFileSync(join(home, 'uninstall.sh'), '');
    expect(installKind(join(home, 'blackbear.mjs'), 'linux')).toEqual({ kind: 'user', dir: home });
    expect(cliVersion()).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it('tells a per-user MSI from a PC-wide one by the folder (ADR 0032)', () => {
    const programFiles = join(home, 'Program Files');
    const machine = join(programFiles, 'Blackbear');
    const user = join(home, 'Local', 'Programs', 'Blackbear');
    for (const dir of [machine, user]) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, MSI_MARKER), '');
    }
    const env = { ProgramFiles: programFiles };
    // The test runs on POSIX too: the check uses Windows separators.
    const win = (dir: string) => `${dir.replace(/\//g, '\\')}\\blackbear.mjs`;
    const kind = (dir: string) =>
      installKind(process.platform === 'win32' ? join(dir, 'blackbear.mjs') : win(dir), 'win32', {
        ProgramFiles: process.platform === 'win32' ? env.ProgramFiles : programFiles,
      });
    if (process.platform === 'win32') {
      expect(kind(machine)).toEqual({ kind: 'managed', dir: machine });
      expect(kind(user)).toEqual({ kind: 'msi-user', dir: user });
    }
    expect(packageName('1.2.3', 'win32', true)).toBe('Blackbear-1.2.3-x64.msi');
    expect(packageName('1.2.3', 'win32')).toBe('Blackbear-1.2.3-win-x64.zip');
  });

  it('upgrades a per-user MSI installation with the next MSI, into the same folder', async () => {
    const { ctx } = context();
    const dir = join(home, 'Programs', 'Blackbear');
    mkdirSync(join(dir, 'bb'), { recursive: true });
    const staging = join(home, 'updates', NEXT);
    mkdirSync(staging, { recursive: true });
    const started: string[][] = [];
    const result = await applyUpdate(
      { ...ctx, platform: 'win32' },
      { version: NEXT, file: join(staging, 'Blackbear-9.0.0-x64.msi'), staging },
      { kind: 'msi-user', dir },
      (file, args) => {
        started.push([file, ...args]);
        return Promise.resolve({ code: 0, output: 'OK\n' });
      },
    );
    expect(result).toEqual({ ok: true });
    const args = started[0] ?? [];
    expect(args[args.indexOf('-File') + 1]).toBe(join(staging, 'apply-msi.ps1'));
    expect(args[args.indexOf('-Dir') + 1]).toBe(dir);
    // No bb/bb.cmd in the folder: BB=0 keeps it left out.
    expect(args[args.indexOf('-Bb') + 1]).toBe('0');
    const script = readFileSync(join(staging, 'apply-msi.ps1'), 'utf8');
    expect(script).toContain('MSIINSTALLPERUSER=1');
    expect(script).toContain('Move-Item -LiteralPath $old -Destination $Dir');
  });
});

describe('update at start (ADR 0039)', () => {
  /** A signed release list for NEXT on the mirror, and the keys that check it. */
  async function signedMirror(): Promise<{ kid: string; publicKey: string }[]> {
    const key = generateSigningKey();
    writeFileSync(join(mirror, 'key.pem'), key.privateKeyPem);
    writeFileSync(join(mirror, 'latest.txt'), `${NEXT}\n`);
    writeFileSync(join(mirror, 'SHA256SUMS.txt'), `${sha(PKG_DATA)}  ${PKG}\n`);
    const io: Io = {
      stdout: { write: () => true },
      stderr: { write: () => true },
      stdinIsTty: false,
      env: { BLACKBEAR_HOME: home },
      cwd: mirror,
    };
    await main(['release', 'sign', '.', 'key.pem', 'corp', '2099-12-31'], io);
    served.set('release.json', readFileSync(join(mirror, 'release.json')));
    return [{ kid: 'corp', publicKey: key.publicKey }];
  }
  function userInstall(): string {
    const dir = join(home, 'app');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'blackbear.mjs'), '');
    writeFileSync(join(dir, process.platform === 'win32' ? 'uninstall.ps1' : 'uninstall.sh'), '');
    return join(dir, 'blackbear.mjs');
  }
  const runtimeWith = (env: Record<string, string> = {}) => {
    let err = '';
    const runtime = {
      io: { stderr: { write: (t: string) => (err += t) }, env: { BLACKBEAR_HOME: home, ...env } },
    } as unknown as Parameters<typeof installOnStart>[0];
    return { runtime, err: () => err };
  };

  it('installs a newer signed version before starting, once', async () => {
    const keys = await signedMirror();
    const entry = userInstall();
    const ran: string[][] = [];
    const run = (file: string, args: readonly string[]) => {
      ran.push([file, ...args]);
      return Promise.resolve({ code: 0, output: 'OK\n' });
    };
    const { ctx } = context({ mode: 'auto', keys });
    const r = runtimeWith();
    expect(await installOnStart(r.runtime, ctx, { entry, run })).toBe(NEXT);
    expect(ran).toHaveLength(1);
    expect(r.err()).toContain(`새 버전 ${NEXT}`);
    // The Blackbear started after it does not try again.
    const after = runtimeWith({ [UPDATED_FROM_ENV]: '0.3.1' });
    expect(await installOnStart(after.runtime, ctx, { entry, run })).toBeNull();
    expect(ran).toHaveLength(1);
  });

  it('starts the running version when it cannot install, is not asked to, or has no signed list', async () => {
    const keys = await signedMirror();
    const entry = userInstall();
    const busy = (_file: string, _args: readonly string[]) =>
      Promise.resolve({ code: 3, output: 'BUSY 1\n' });
    const r = runtimeWith();
    expect(
      await installOnStart(r.runtime, context({ mode: 'auto', keys }).ctx, { entry, run: busy }),
    ).toBeNull();
    expect(r.err()).toContain('지금 버전으로 시작합니다');
    const never = (_file: string, _args: readonly string[]) => {
      throw new Error('must not install');
    };
    // Notices only, or a list without a signature: nothing is installed at start.
    expect(
      await installOnStart(runtimeWith().runtime, context({ mode: 'notify', keys }).ctx, {
        entry,
        run: never,
      }),
    ).toBeNull();
    served.delete('release.json');
    expect(
      await installOnStart(runtimeWith().runtime, context({ mode: 'auto' }).ctx, {
        entry,
        run: never,
      }),
    ).toBeNull();
    // A development run (the repository) never installs.
    expect(
      await installOnStart(runtimeWith().runtime, context({ mode: 'auto', keys }).ctx, {
        entry: 'bin.js',
        run: never,
      }),
    ).toBeNull();
  });

  it('does not wait for a mirror that failed a moment ago', async () => {
    const entry = userInstall();
    const down = context({ mode: 'auto', source: 'http://127.0.0.1:9/bb' }).ctx;
    await checkForUpdate(down); // fails and is remembered
    const started = Date.now();
    expect(await installOnStart(runtimeWith().runtime, down, { entry })).toBeNull();
    expect(Date.now() - started).toBeLessThan(1000);
  });
});
