// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

/**
 * `npm run test:install`: runs the install scenarios (install -> doctor ->
 * mock chat -> "bb" conflict -> uninstall) against the packages built by
 * `npm run package`. Windows runs the zip in a temporary profile; the Linux
 * package runs on Linux, or under WSL (Ubuntu-24.04) from Windows.
 */

import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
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

// The scenarios run from a temporary folder, and Windows PowerShell keeps its
// module analysis cache there too: with a temporary profile it may not find
// its usual folder and would write "Microsoft\Windows\PowerShell\..." into the
// current folder (once it did, in the repository root).
const scratch = mkdtempSync(join(tmpdir(), 'bb-install-tests-'));
process.env.PSModuleAnalysisCachePath = join(scratch, 'ModuleAnalysisCache');
const run = (command, args, cwd = scratch) =>
  execFileSync(command, args, { stdio: 'inherit', cwd });

/** Removes that PowerShell cache (and only it) if it still lands in the repository root. */
function removeStrayPowerShellCache() {
  const top = join(root, 'Microsoft');
  const cache = join(top, 'Windows', 'PowerShell', 'ModuleAnalysisCache');
  if (existsSync(cache)) rmSync(cache, { force: true });
  for (const dir of [join(top, 'Windows', 'PowerShell'), join(top, 'Windows'), top]) {
    try {
      if (existsSync(dir) && readdirSync(dir).length === 0) rmdirSync(dir);
    } catch {
      // Something else is in there: left alone.
    }
  }
}

process.on('exit', () => {
  removeStrayPowerShellCache();
  // A process that just ended (WSL, PowerShell) may still hold the folder for a
  // moment; it is in the temp folder, so it is left there rather than failing the run.
  try {
    rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  } catch {
    process.stdout.write(`(임시 폴더를 지우지 못했습니다: ${scratch})\n`);
  }
});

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
  process.stdout.write('== Windows, CLI inside the VS Code extension ==\n');
  run(process.execPath, [join(here, 'install-vsix.mjs')]);
  process.stdout.write('== Linux (WSL Ubuntu-24.04) ==\n');
  const toWsl = (p) => `/mnt/${p[0].toLowerCase()}${p.slice(2).replaceAll('\\', '/')}`;
  run(
    'wsl.exe',
    ['-d', 'Ubuntu-24.04', '--', 'sh', toWsl(join(here, 'install-linux.sh')), toWsl(tarball)],
    // WSL holds the folder it starts in for a moment after it ends, so it does
    // not start in the scratch folder (which is removed at the end).
    tmpdir(),
  );
} else {
  process.stdout.write('== Linux ==\n');
  run('sh', [join(here, 'install-linux.sh'), tarball]);
}
