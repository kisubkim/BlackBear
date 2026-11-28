// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

/**
 * The CLI shipped in the platform VSIX (ADR 0041), on Windows: unpacks the
 * win32-x64 VSIX, checks core.json against the archive, installs the CLI with
 * the VSIX's own install-core.ps1 into a temporary profile (no PATH, no app
 * list entry), runs it, and checks that an install folder in use is refused
 * (exit 3) without changing it. The Linux VSIX is checked for the same files.
 */

import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const version = JSON.parse(
  readFileSync(join(root, 'packages', 'cli', 'package.json'), 'utf8'),
).version;
const release = join(root, 'dist', 'release');
const work = mkdtempSync(join(tmpdir(), 'bb-vsix-'));
const fail = (message) => {
  process.stderr.write(`FAIL ${message}\n`);
  process.exit(1);
};
const ps = (script, env = process.env) =>
  spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', script], {
    encoding: 'utf8',
    env,
    cwd: work,
  });

function unpack(target) {
  const vsix = join(release, `Blackbear-vscode-${version}-${target}.vsix`);
  if (!existsSync(vsix)) fail(`no ${vsix}`);
  const out = join(work, target);
  mkdirSync(out);
  // Windows' own tar reads zip files (a GNU tar earlier on PATH does not).
  execFileSync(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe'), [
    '-xf',
    vsix,
    '-C',
    out,
  ]);
  const core = join(out, 'extension', 'core');
  const info = JSON.parse(readFileSync(join(core, 'core.json'), 'utf8'));
  if (info.version !== version) fail(`${target} core version ${info.version}`);
  const sha = createHash('sha256')
    .update(readFileSync(join(core, info.archive)))
    .digest('hex');
  if (sha !== info.sha256) fail(`${target} core sha256`);
  return { core, info };
}

let holder;
try {
  const linux = unpack('linux-x64');
  if (!existsSync(join(linux.core, 'install-core.sh'))) fail('linux install-core.sh');
  if (!linux.info.archive.endsWith('-linux-x64.tar.gz')) fail('linux archive');
  process.stdout.write('ok linux vsix\n');

  const { core, info } = unpack('win32-x64');
  const profile = join(work, 'profile');
  mkdirSync(profile);
  const dir = join(work, 'apps', 'Blackbear');
  const env = { ...process.env, USERPROFILE: profile, BLACKBEAR_HOME: join(profile, '.blackbear') };
  const install = `& '${join(core, 'install-core.ps1')}' -Archive '${join(core, info.archive)}' -Dir '${dir}' -NoPath -NoAppEntry; exit $LASTEXITCODE`;
  const first = ps(install, env);
  if (first.status !== 0) fail(`install: ${first.status} ${first.stdout}${first.stderr}`);
  const got = execFileSync(
    join(dir, 'node', 'node.exe'),
    [join(dir, 'blackbear.mjs'), '--version'],
    {
      encoding: 'utf8',
    },
  ).trim();
  if (got !== version) fail(`installed version ${got}`);
  process.stdout.write(`ok installed ${got}\n`);

  // Blackbear running from the folder: refused, folder unchanged.
  holder = spawn(join(dir, 'node', 'node.exe'), ['-e', 'setTimeout(() => {}, 60000)'], {
    stdio: 'ignore',
  });
  await sleep(1500);
  const busy = ps(install, env);
  if (busy.status !== 3) fail(`busy install: ${busy.status} ${busy.stdout}`);
  if (!existsSync(join(dir, 'blackbear.mjs'))) fail('busy install changed the folder');
  process.stdout.write('ok busy refused\n');
  process.stdout.write('PASS\n');
} finally {
  holder?.kill();
  await sleep(500);
  try {
    rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  } catch {
    process.stdout.write(`(임시 폴더를 지우지 못했습니다: ${work})\n`);
  }
}
