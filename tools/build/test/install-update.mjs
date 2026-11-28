// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

/**
 * Update scenario (part of `npm run test:install`, Windows, ADR 0015):
 * installs the current package per user, publishes a "next" version (the same
 * package with a higher version number) on a local signed mirror, runs
 * `blackbear update` from the installed copy and checks that it replaced
 * itself with the next version (signed list, user PATH untouched).
 */

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const version = JSON.parse(
  readFileSync(join(root, 'packages', 'cli', 'package.json'), 'utf8'),
).version;
const [major, minor, patch] = version.split('.').map(Number);
const next = `${major}.${minor}.${patch + 100}`;
const zip = join(root, 'dist', 'release', `Blackbear-${version}-win-x64.zip`);

function run(file, args, env) {
  return new Promise((resolve) => {
    const child = spawn(file, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    child.on('close', (code) => resolve({ code, out }));
  });
}
const ps = (command, env) =>
  run('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', command], env);

const work = mkdtempSync(join(tmpdir(), 'bb-update-'));
const mirror = join(work, 'mirror');
mkdirSync(mirror);
const server = createServer((req, res) => {
  const path = join(mirror, basename(decodeURIComponent((req.url ?? '/').split('?')[0])));
  if (!existsSync(path)) {
    res.writeHead(404).end();
    return;
  }
  res.writeHead(200).end(readFileSync(path));
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const source = `http://127.0.0.1:${server.address().port}/bb`;

let failed = false;
const fail = (message) => {
  process.stdout.write(`FAIL: ${message}\n`);
  failed = true;
};
const dir = join(work, 'apps', 'Blackbear');
const dropped = new Set(['BLACKBEAR_DOWNLOAD_BASE', 'BLACKBEAR_VERSION', 'BLACKBEAR_CONFIG']);
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !dropped.has(k)));
Object.assign(env, {
  USERPROFILE: join(work, 'profile'),
  BLACKBEAR_HOME: join(work, 'profile', '.blackbear'),
  BLACKBEAR_ADMIN_POLICY: join(work, 'policy.json'),
});
const bb = (...args) => run('cmd.exe', ['/d', '/c', join(dir, 'blackbear.cmd'), ...args], env);

try {
  // 1. The "next" package: the current one with a higher version number.
  const nextName = `Blackbear-${next}-win-x64`;
  const unpacked = join(work, 'unpacked');
  let r = await ps(`Expand-Archive -LiteralPath '${zip}' -DestinationPath '${unpacked}'`, env);
  if (r.code !== 0) throw new Error(`expand: ${r.out}`);
  const pkg = join(unpacked, `Blackbear-${version}-win-x64`);
  const script = join(pkg, 'blackbear.mjs');
  const before = readFileSync(script, 'utf8');
  const after = before.replace(`cachedVersion = "${version}"`, `cachedVersion = "${next}"`);
  if (after === before) throw new Error('version literal not found in the bundle');
  writeFileSync(script, after);
  r = await ps(
    `Rename-Item '${pkg}' '${nextName}'; Compress-Archive -Path '${join(unpacked, nextName)}' -DestinationPath '${join(mirror, `${nextName}.zip`)}'`,
    env,
  );
  if (r.code !== 0) throw new Error(`zip: ${r.out}`);
  const digest = createHash('sha256')
    .update(readFileSync(join(mirror, `${nextName}.zip`)))
    .digest('hex');
  writeFileSync(join(mirror, 'SHA256SUMS.txt'), `${digest}  ${nextName}.zip\n`);
  writeFileSync(join(mirror, 'latest.txt'), `${next}\n`);

  // 2. Install the current version per user (PATH unchanged).
  mkdirSync(env.USERPROFILE, { recursive: true });
  r = await ps(
    `$x = Join-Path '${work}' 'current'; Expand-Archive -LiteralPath '${zip}' -DestinationPath $x; & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $x 'Blackbear-${version}-win-x64\\install.ps1') -Dir '${dir}' -NoPath -NoAppEntry`,
    env,
  );
  if ((await bb('--version')).out.trim() !== version) throw new Error(`install: ${r.out}`);
  process.stdout.write(`ok installed ${version}\n`);

  // 3. A signing key, the signed release list and a policy that turns updates on.
  const keys = join(work, 'keys');
  mkdirSync(keys);
  r = await bb('policy', 'keygen', keys, 'test-1');
  if (r.code !== 0) throw new Error(`keygen: ${r.out}`);
  const pub = JSON.parse(readFileSync(join(keys, 'policy-signing.json'), 'utf8')).keys[0];
  r = await bb('release', 'sign', mirror, join(keys, 'test-1.private.pem'), 'test-1', '2099-12-31');
  if (r.code !== 0) throw new Error(`release sign: ${r.out}`);
  writeFileSync(
    env.BLACKBEAR_ADMIN_POLICY,
    JSON.stringify({ schemaVersion: 3, updates: { mode: 'notify', source, keys: [pub] } }),
  );
  r = await bb('update', 'check');
  if (!r.out.includes(`새 버전 ${next}`) || !r.out.includes('서명 확인됨')) fail(`check: ${r.out}`);
  else process.stdout.write(`ok check finds ${next} (signed)\n`);

  // 4. Update: the running copy moves its folder aside and installs the next version.
  r = await bb('update');
  if (r.code !== 0) fail(`update: ${r.out}`);
  if (process.env.BB_KEEP)
    process.stdout.write(`update output:
${r.out}
work: ${work}
`);
  const now = (await bb('--version')).out.trim();
  if (now !== next) {
    const log = join(env.BLACKBEAR_HOME, 'updates', 'install.log');
    fail(
      `version after update: ${now}\n${existsSync(log) ? readFileSync(log, 'utf8') : '(no log)'}`,
    );
  } else process.stdout.write(`ok updated to ${next}\n`);
  r = await bb('update', 'check');
  if (!r.out.includes('최신 버전')) fail(`after update: ${r.out}`);
  else process.stdout.write('ok up to date\n');
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
} finally {
  server.close();
  if (!process.env.BB_KEEP) await ps(`& '${join(dir, 'uninstall.ps1')}' -Dir '${dir}'`, env);
  await sleep(4000);
  if (!process.env.BB_KEEP) rmSync(work, { recursive: true, force: true });
}
process.stdout.write(failed ? 'FAIL\n' : 'PASS\n');
process.exitCode = failed ? 1 : 0;
