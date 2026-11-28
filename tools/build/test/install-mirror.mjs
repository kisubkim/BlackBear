// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

/**
 * Company mirror scenario (part of `npm run test:install`, Windows): builds a
 * mirror folder for http://127.0.0.1:<port>, serves it, and runs the one-line
 * install exactly as a user would (`irm <mirror>/get.ps1 | iex`) with no
 * environment variable pointing at the mirror. Installs into a temporary
 * folder without changing PATH, checks the version, then uninstalls.
 */

import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { buildMirror } from '../mirror.mjs';

function run(file, args, env) {
  return new Promise((resolve) => {
    const child = spawn(file, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    child.on('close', (code) => resolve({ code, out }));
  });
}

const work = mkdtempSync(join(tmpdir(), 'bb-mirror-'));
const folder = join(work, 'mirror');
const requests = [];
const server = createServer((req, res) => {
  const name = basename(decodeURIComponent((req.url ?? '/').split('?')[0]));
  requests.push(name);
  const path = join(folder, name);
  if (!name || !existsSync(path)) {
    res.writeHead(404).end();
    return;
  }
  res.writeHead(200).end(readFileSync(path));
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const { port } = server.address();

let failed = false;
const fail = (message) => {
  process.stdout.write(`FAIL: ${message}\n`);
  failed = true;
};
try {
  const { url, version } = buildMirror(`http://127.0.0.1:${port}/blackbear`, folder);
  const dir = join(work, 'apps', 'Blackbear');
  const env = { ...process.env };
  delete env.BLACKBEAR_DOWNLOAD_BASE;
  delete env.BLACKBEAR_VERSION;
  Object.assign(env, {
    BLACKBEAR_INSTALL_DIR: dir,
    BLACKBEAR_NO_PATH: '1',
    // The zip installer: an MSI would register a product for the real user of this PC.
    BLACKBEAR_PACKAGE: 'zip',
    BLACKBEAR_NO_APP_ENTRY: '1',
    USERPROFILE: join(work, 'profile'),
    BLACKBEAR_HOME: join(work, 'profile', '.blackbear'),
  });
  // The window's folder before and after: "irm | iex" runs in it and must leave it as it was.
  const install = await run(
    'powershell.exe',
    [
      '-NoProfile',
      '-ExecutionPolicy',
      'Bypass',
      '-Command',
      `Set-Location -LiteralPath '${work}'; irm ${url}/get.ps1 | iex; Write-Output "CWD=$((Get-Location).ProviderPath)"`,
    ],
    env,
  );
  const cwd = /CWD=(.*)/.exec(install.out)?.[1]?.trim();
  if (install.code !== 0) fail(`one-line install exit ${install.code}\n${install.out}`);
  else if (!requests.includes('latest.txt')) fail('latest.txt was not read from the mirror');
  else if (cwd?.toLowerCase() !== work.toLowerCase()) fail(`the window moved to ${cwd}`);
  else {
    process.stdout.write('ok mirror install\n');
    const ver = await run('cmd.exe', ['/d', '/c', join(dir, 'blackbear.cmd'), '--version'], env);
    if (ver.out.trim() !== version) fail(`version: ${ver.out.trim()}`);
    else process.stdout.write(`ok mirror version ${version}\n`);
    await run(
      'powershell.exe',
      [
        '-NoProfile',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        join(dir, 'uninstall.ps1'),
        '-Dir',
        dir,
      ],
      env,
    );
    process.stdout.write('ok mirror uninstall\n');
  }
} finally {
  server.close();
  // The uninstaller removes its folder a moment later.
  await sleep(4000);
  rmSync(work, { recursive: true, force: true });
}
process.stdout.write(failed ? 'FAIL\n' : 'PASS\n');
process.exitCode = failed ? 1 : 0;
