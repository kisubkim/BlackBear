// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

/**
 * Portable release packages (ROADMAP Phase 8, option B): the release bundle
 * (`npm run bundle`) plus the official Node.js runtime, launchers and
 * per-user install scripts.
 *
 *   dist/release/Blackbear-<version>-win-x64.zip
 *   dist/release/Blackbear-<version>-linux-x64.tar.gz
 *   dist/release/SHA256SUMS.txt          (checksums of the two archives)
 *
 * Both carry the CycloneDX SBOM of the shipped dependencies (sbom.cdx.json),
 * the third-party notices and the admin policy deployment scripts (ADR 0012).
 *
 * Node.js downloads are verified against the release's SHASUMS256.txt and
 * cached in `.cache/node/`. Archives are written by this script (zip and tar
 * with Node's zlib) so the result is the same on Windows and Linux, and the
 * Linux files keep their executable bits.
 */

import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync, gzipSync } from 'node:zlib';
import { zip } from './zip.mjs';
import { generateSbom } from '../compliance/dist/sbom.js';

/** Runtime shipped in the packages (Node.js LTS). */
const NODE_VERSION = '24.22.1';
const NODE_DIST = `https://nodejs.org/dist/v${NODE_VERSION}`;

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const release = join(root, 'dist', 'release');
const templates = join(root, 'tools', 'build', 'templates');
const cache = join(root, '.cache', 'node', `v${NODE_VERSION}`);
const version = JSON.parse(
  readFileSync(join(root, 'packages', 'cli', 'package.json'), 'utf8'),
).version;

function fail(message) {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

if (!existsSync(join(release, 'blackbear.mjs'))) {
  fail('dist/release/blackbear.mjs가 없습니다. 먼저 npm run bundle을 실행하세요.');
}

// ---- Node.js runtime (downloaded once, checksum verified) ----

async function download(name) {
  const path = join(cache, name.replaceAll('/', '_'));
  if (existsSync(path)) return readFileSync(path);
  process.stdout.write(`내려받는 중: ${NODE_DIST}/${name}\n`);
  const res = await globalThis.fetch(`${NODE_DIST}/${name}`);
  if (!res.ok) fail(`내려받기 실패 (HTTP ${res.status}): ${name}`);
  const data = Buffer.from(await res.arrayBuffer());
  mkdirSync(cache, { recursive: true });
  writeFileSync(path, data);
  return data;
}

const sums = (await download('SHASUMS256.txt')).toString('utf8');
async function verified(name) {
  const data = await download(name);
  const line = sums.split('\n').find((l) => l.trim().endsWith(`  ${name}`));
  const expected = line?.split(/\s+/)[0];
  const actual = createHash('sha256').update(data).digest('hex');
  if (!expected || expected !== actual) fail(`체크섬 불일치: ${name}`);
  return data;
}

/** Reads entries of a (gzipped) ustar archive: name → { data, mode }. */
function readTar(gz, wanted) {
  const tar = gunzipSync(gz);
  const found = new Map();
  for (let at = 0; at + 512 <= tar.length;) {
    const header = tar.subarray(at, at + 512);
    if (header.every((b) => b === 0)) break;
    const field = (from, len) =>
      header
        .subarray(from, from + len)
        .toString('utf8')
        .replace(/\0.*$/s, '');
    const size = parseInt(field(124, 12).trim() || '0', 8);
    const prefix = field(345, 155);
    const name = prefix ? `${prefix}/${field(0, 100)}` : field(0, 100);
    const type = String.fromCharCode(header[156] || 48);
    if (type === '0' && wanted.includes(name)) {
      found.set(name, {
        data: Buffer.from(tar.subarray(at + 512, at + 512 + size)),
        mode: parseInt(field(100, 8).trim() || '644', 8),
      });
    }
    at += 512 + Math.ceil(size / 512) * 512;
  }
  return found;
}

const nodeExe = await verified('win-x64/node.exe');
const linuxName = `node-v${NODE_VERSION}-linux-x64`;
const linuxTar = readTar(await verified(`${linuxName}.tar.gz`), [
  `${linuxName}/bin/node`,
  `${linuxName}/LICENSE`,
]);
const nodeLinux = linuxTar.get(`${linuxName}/bin/node`);
const nodeLicense = linuxTar.get(`${linuxName}/LICENSE`);
if (!nodeLinux || !nodeLicense) fail('Node.js 배포본에서 bin/node 또는 LICENSE를 찾지 못했습니다.');

// ---- Package contents ----

const text = (path) => readFileSync(path, 'utf8');
const fill = (s) =>
  s.replaceAll('{{VERSION}}', version).replaceAll('{{NODE_VERSION}}', NODE_VERSION);
/** Windows text files: CRLF; PowerShell scripts also need a BOM to read Korean text as UTF-8. */
const windowsText = (s, bom = false) =>
  Buffer.from((bom ? '﻿' : '') + s.replace(/\r?\n/g, '\r\n'), 'utf8');

const common = [
  { path: 'blackbear.mjs', data: readFileSync(join(release, 'blackbear.mjs')) },
  { path: 'COPYRIGHT', data: readFileSync(join(release, 'COPYRIGHT')) },
  { path: 'THIRD_PARTY_NOTICES.txt', data: readFileSync(join(release, 'THIRD_PARTY_NOTICES.txt')) },
  // Production dependencies only: what is inside the bundle.
  {
    path: 'sbom.cdx.json',
    data: Buffer.from(`${JSON.stringify(generateSbom(root, true), null, 2)}\n`),
  },
  { path: 'node/LICENSE', data: nodeLicense.data },
  ...readdirSync(join(root, 'examples'))
    .filter((f) => f.endsWith('.json') || f.endsWith('.yaml'))
    .map((f) => ({ path: `examples/${f}`, data: readFileSync(join(root, 'examples', f)) })),
  // Example skills (ADR 0029): copied to ~/.blackbear/skills or the policy folder's skills.
  ...readdirSync(join(root, 'examples', 'skills'), { recursive: true })
    .map((f) => String(f).replace(/\\/g, '/'))
    .filter((f) => statSync(join(root, 'examples', 'skills', f)).isFile())
    .sort()
    .map((f) => ({
      path: `examples/skills/${f}`,
      data: readFileSync(join(root, 'examples', 'skills', f)),
    })),
  // /diagram draws Mermaid in the browser with this file (MIT), next to the bundle.
  {
    path: 'assets/mermaid.min.js',
    data: readFileSync(join(root, 'node_modules', 'mermaid', 'dist', 'mermaid.min.js')),
  },
  // User guide with its screenshots (images/ next to the guide, as in the repository).
  { path: 'docs/USER_GUIDE.md', data: readFileSync(join(root, 'docs', 'USER_GUIDE.md')) },
  ...readdirSync(join(root, 'docs', 'images'))
    .filter((f) => f.endsWith('.svg'))
    .map((f) => ({
      path: `docs/images/${f}`,
      data: readFileSync(join(root, 'docs', 'images', f)),
    })),
];
const guide = fill(text(join(templates, 'common', 'README-설치.txt')));

const win = [
  ...common,
  { path: 'README-설치.txt', data: windowsText(guide, true) },
  { path: 'node/node.exe', data: nodeExe },
  ...['blackbear.cmd', 'install.cmd', 'uninstall.cmd'].map((f) => ({
    path: f,
    data: windowsText(text(join(templates, 'win', f))),
  })),
  { path: 'bb.cmd', data: windowsText(text(join(templates, 'win', 'blackbear.cmd'))) },
  {
    path: 'install-policy.cmd',
    data: windowsText(text(join(templates, 'win', 'install-policy.cmd'))),
  },
  ...['install.ps1', 'uninstall.ps1', 'install-policy.ps1'].map((f) => ({
    path: f,
    data: windowsText(text(join(templates, 'win', f)), true),
  })),
];

const linux = [
  ...common,
  { path: 'README-설치.txt', data: Buffer.from(guide, 'utf8') },
  { path: 'node/node', data: nodeLinux.data, mode: 0o755 },
  ...['blackbear', 'install.sh', 'uninstall.sh', 'install-policy.sh'].map((f) => ({
    path: f,
    data: Buffer.from(text(join(templates, 'linux', f)).replace(/\r\n/g, '\n'), 'utf8'),
    mode: 0o755,
  })),
];

// ---- Archive writers ----

function tarGz(entries) {
  const blocks = [];
  const mtime = Math.floor(Date.now() / 1000);
  const dirs = new Set();
  for (const entry of entries) {
    const parts = entry.path.split('/');
    for (let i = 1; i < parts.length; i++) dirs.add(`${parts.slice(0, i).join('/')}/`);
  }
  const header = (name, size, mode, type) => {
    const h = Buffer.alloc(512);
    const nameBytes = Buffer.from(name, 'utf8');
    if (nameBytes.length > 100) fail(`tar 경로가 너무 깁니다: ${name}`);
    nameBytes.copy(h, 0);
    const octal = (value, at, len) =>
      h.write(`${value.toString(8).padStart(len - 1, '0')}\0`, at, 'ascii');
    octal(mode, 100, 8);
    octal(0, 108, 8);
    octal(0, 116, 8);
    octal(size, 124, 12);
    octal(mtime, 136, 12);
    h.write('        ', 148, 'ascii');
    h.write(type, 156, 'ascii');
    h.write('ustar\0', 257, 'ascii');
    h.write('00', 263, 'ascii');
    const sum = h.reduce((a, b) => a + b, 0);
    h.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 'ascii');
    return h;
  };
  for (const dir of [...dirs].sort()) blocks.push(header(dir, 0, 0o755, '5'));
  for (const entry of entries) {
    blocks.push(header(entry.path, entry.data.length, entry.mode ?? 0o644, '0'), entry.data);
    const pad = (512 - (entry.data.length % 512)) % 512;
    if (pad > 0) blocks.push(Buffer.alloc(pad));
  }
  blocks.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(blocks), { level: 9 });
}

const prefix = (entries, top) => entries.map((e) => ({ ...e, path: `${top}/${e.path}` }));
const winName = `Blackbear-${version}-win-x64`;
const linuxNameOut = `Blackbear-${version}-linux-x64`;
writeFileSync(join(release, `${winName}.zip`), zip(prefix(win, winName)));
writeFileSync(join(release, `${linuxNameOut}.tar.gz`), tarGz(prefix(linux, linuxNameOut)));

// ---- Server kit (mirror and policy server, docs/SERVER_OPERATIONS.md) ----
// One set of files for both systems: .zip for Windows, .tar.gz keeps the
// Linux scripts executable. No Node.js inside: the server uses the Node.js
// installed with Blackbear (or python3 on Linux).
const kitDir = join(root, 'tools', 'server');
const kitFiles = (dir) => readdirSync(join(kitDir, dir)).filter((f) => !f.endsWith('.d.mts'));
const serverKit = [
  { path: 'COPYRIGHT', data: readFileSync(join(release, 'COPYRIGHT')) },
  { path: 'README.md', data: readFileSync(join(kitDir, 'README.md')) },
  { path: 'SERVER_OPERATIONS.md', data: readFileSync(join(root, 'docs', 'SERVER_OPERATIONS.md')) },
  { path: 'POLICY_DEPLOYMENT.md', data: readFileSync(join(root, 'docs', 'POLICY_DEPLOYMENT.md')) },
  ...['TELEMETRY_AND_UPDATES.md', 'MULTI_AGENT.md', 'SKILLS.md'].map((f) => ({
    path: f,
    data: readFileSync(join(root, 'docs', f)),
  })),
  ...[
    'serve.mjs',
    'make-mirror.mjs',
    'publish-policy.mjs',
    'prepare-policy.mjs',
    'check-server.mjs',
    'skills-zip.mjs',
  ].map((f) => ({
    path: f,
    data: readFileSync(join(kitDir, f)),
  })),
  {
    path: 'serve.py',
    data: Buffer.from(text(join(kitDir, 'serve.py')).replace(/\r\n/g, '\n')),
    mode: 0o755,
  },
  ...['get.ps1', 'get.sh'].map((f) => ({
    path: `templates/${f}`,
    data: readFileSync(join(root, 'install', f)),
  })),
  ...kitFiles('windows').map((f) => ({
    path: `windows/${f}`,
    // Windows PowerShell 5.1 reads a .ps1 without a BOM in the ANSI code page.
    data: windowsText(text(join(kitDir, 'windows', f)), f.endsWith('.ps1')),
  })),
  ...kitFiles('linux').map((f) => ({
    path: `linux/${f}`,
    data: Buffer.from(text(join(kitDir, 'linux', f)).replace(/\r\n/g, '\n'), 'utf8'),
    mode: f.endsWith('.sh') && f !== 'settings.sh' && f !== 'common.sh' ? 0o755 : 0o644,
  })),
  // Operations console (console/console.mjs) and the pages it serves.
  ...kitFiles('console')
    .filter((f) => f.endsWith('.mjs'))
    .map((f) => ({ path: `console/${f}`, data: readFileSync(join(kitDir, 'console', f)) })),
  ...readdirSync(join(kitDir, 'console', 'public'))
    .filter((f) => !f.endsWith('.d.ts'))
    .map((f) => ({
      path: `console/public/${f}`,
      data: readFileSync(join(kitDir, 'console', 'public', f)),
    })),
  // Screenshots referenced by SERVER_OPERATIONS.md (images/console/...).
  ...readdirSync(join(root, 'docs', 'images', 'console')).map((f) => ({
    path: `images/console/${f}`,
    data: readFileSync(join(root, 'docs', 'images', 'console', f)),
  })),
  // Starting points for the console's policy and config.json builders.
  ...readdirSync(join(root, 'examples'))
    .filter((f) => /^(admin-policy|config).*\.json$/.test(f))
    .map((f) => ({ path: `examples/${f}`, data: readFileSync(join(root, 'examples', f)) })),
];
const kitName = `Blackbear-${version}-server-kit`;
writeFileSync(join(release, `${kitName}.zip`), zip(prefix(serverKit, kitName)));
writeFileSync(join(release, `${kitName}.tar.gz`), tarGz(prefix(serverKit, kitName)));
// Staging folder for the MSI (`npm run package:msi`, ADR 0014): the Windows files
// without the per-user install scripts; "bb" in its own folder so the MSI can leave it out.
const stage = join(release, 'msi-stage');
rmSync(stage, { recursive: true, force: true });
const perUser = new Set(['install.cmd', 'install.ps1', 'uninstall.cmd', 'uninstall.ps1', 'bb.cmd']);
for (const entry of win.filter((e) => !perUser.has(e.path))) {
  const target = join(stage, 'app', entry.path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, entry.data);
}
// Marks an MSI installation, so the updater uses the MSI (installKind in packages/cli/src/update.ts).
writeFileSync(
  join(stage, 'app', 'installed-by-msi.txt'),
  windowsText('Installed by the Blackbear MSI. Updates come as a new MSI.\n'),
);
mkdirSync(join(stage, 'bb'), { recursive: true });
writeFileSync(
  join(stage, 'bb', 'bb.cmd'),
  windowsText('@echo off\nrem Short command for Blackbear (MSI).\n"%~dp0..\\blackbear.cmd" %*\n'),
);

// Checksums to publish with the release (`sha256sum -c` / Get-FileHash).
// The VS Code extension (vsix.mjs, run before this script) is released with them (ADR 0018).
const vsixName = `Blackbear-vscode-${version}.vsix`;
const releaseSums = [
  `${winName}.zip`,
  `${linuxNameOut}.tar.gz`,
  `${kitName}.zip`,
  `${kitName}.tar.gz`,
  ...(existsSync(join(release, vsixName)) ? [vsixName] : []),
]
  .map(
    (f) =>
      `${createHash('sha256')
        .update(readFileSync(join(release, f)))
        .digest('hex')}  ${f}`,
  )
  .join('\n');
writeFileSync(join(release, 'SHA256SUMS.txt'), `${releaseSums}\n`);
process.stdout.write(
  `dist/release/${winName}.zip\ndist/release/${linuxNameOut}.tar.gz\n(Node.js v${NODE_VERSION} 포함)\ndist/release/${kitName}.zip, .tar.gz (운영 서버 키트)\n`,
);
