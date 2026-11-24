// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

/**
 * `npm run package:msi` (Windows): builds dist/release/Blackbear-<version>-x64.msi
 * from the staging folder `npm run package` leaves in dist/release/msi-stage,
 * with WiX 5 from the repository's dotnet tool manifest (ADR 0014).
 */

import { Buffer } from 'node:buffer';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const release = join(root, 'dist', 'release');
const stage = join(release, 'msi-stage');
const version = JSON.parse(
  readFileSync(join(root, 'packages', 'cli', 'package.json'), 'utf8'),
).version;
const out = join(release, `Blackbear-${version}-x64.msi`);

if (process.platform !== 'win32') {
  process.stderr.write('MSI는 Windows에서만 만듭니다.\n');
  process.exit(1);
}
if (!existsSync(join(stage, 'app', 'blackbear.mjs'))) {
  process.stderr.write(`스테이징 폴더가 없습니다: ${stage} (먼저 npm run package)\n`);
  process.exit(1);
}

// The custom action's script (ADR 0032), as -EncodedCommand (UTF-16LE base64): no file to ship.
const removeScript = readFileSync(
  join(root, 'tools', 'build', 'msi', 'remove-machine-install.ps1'),
  'utf8',
)
  .split(/\r?\n/)
  .filter((line) => !line.startsWith('#'))
  .join('\n');
const removeCommand = Buffer.from(removeScript, 'utf16le').toString('base64');

const run = (args) => execFileSync('dotnet', args, { cwd: root, stdio: 'inherit' });
run(['tool', 'restore']);
run([
  'tool',
  'run',
  'wix',
  'build',
  join(root, 'tools', 'build', 'msi', 'Blackbear.wxs'),
  '-arch',
  'x64',
  '-d',
  `Version=${version}`,
  '-d',
  `RemoveMachineInstallCommand=${removeCommand}`,
  '-bindpath',
  `stage=${join(stage, 'app')}`,
  '-bindpath',
  `bb=${join(stage, 'bb')}`,
  '-o',
  out,
]);

// Add the MSI to the release checksums.
const sumsPath = join(release, 'SHA256SUMS.txt');
const name = `Blackbear-${version}-x64.msi`;
const lines = (existsSync(sumsPath) ? readFileSync(sumsPath, 'utf8') : '')
  .split('\n')
  .filter((l) => l !== '' && !l.endsWith(`  ${name}`));
lines.push(`${createHash('sha256').update(readFileSync(out)).digest('hex')}  ${name}`);
writeFileSync(sumsPath, `${lines.join('\n')}\n`);
process.stdout.write(`dist/release/${name}\n`);
