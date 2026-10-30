// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

/**
 * `npm run test:install`: runs the install scenarios (install -> doctor ->
 * mock chat -> "bb" conflict -> uninstall) against the packages built by
 * `npm run package`. Windows runs the zip in a temporary profile; the Linux
 * package runs on Linux, or under WSL (Ubuntu-24.04) from Windows.
 */

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const version = JSON.parse(
  readFileSync(join(root, 'packages', 'cli', 'package.json'), 'utf8'),
).version;
const release = join(root, 'dist', 'release');
const zip = join(release, `Blackbear-${version}-win-x64.zip`);
const tarball = join(release, `Blackbear-${version}-linux-x64.tar.gz`);
const here = join(root, 'tools', 'build', 'test');

for (const file of [zip, tarball]) {
  if (!existsSync(file)) {
    process.stderr.write(`패키지가 없습니다: ${file} (먼저 npm run package)\n`);
    process.exit(1);
  }
}

const run = (command, args) => execFileSync(command, args, { stdio: 'inherit' });

if (process.platform === 'win32') {
  process.stdout.write('== Windows ==\n');
  run('powershell.exe', [
    '-NoProfile',
    '-ExecutionPolicy',
    'Bypass',
    '-File',
    join(here, 'install-windows.ps1'),
    zip,
  ]);
  process.stdout.write('== Windows, company mirror one-line install ==\n');
  run(process.execPath, [join(here, 'install-mirror.mjs')]);
  process.stdout.write('== Windows, update from a signed mirror ==\n');
  run(process.execPath, [join(here, 'install-update.mjs')]);
  process.stdout.write('== Linux (WSL Ubuntu-24.04) ==\n');
  const toWsl = (p) => `/mnt/${p[0].toLowerCase()}${p.slice(2).replaceAll('\\', '/')}`;
  run('wsl.exe', [
    '-d',
    'Ubuntu-24.04',
    '--',
    'sh',
    toWsl(join(here, 'install-linux.sh')),
    toWsl(tarball),
  ]);
} else {
  process.stdout.write('== Linux ==\n');
  run('sh', [join(here, 'install-linux.sh'), tarball]);
}
