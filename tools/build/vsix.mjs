// Copyright (c) 2026 Kisub Kim
// SPDX-License-Identifier: MIT

/**
 * VS Code extension package (ADR 0018):
 *
 *   dist/release/Blackbear-vscode-<version>-win32-x64.vsix   (with the Windows CLI, ADR 0041)
 *   dist/release/Blackbear-vscode-<version>-linux-x64.vsix   (with the Linux CLI)
 *   dist/release/Blackbear-vscode-<version>.vsix             (no CLI: before package.mjs)
 *
 * The extension is bundled into one CommonJS file with esbuild (`vscode` is
 * provided by the editor) and written as a VSIX (an OPC zip) by this script,
 * so no packaging tool or Marketplace access is needed. Install it with
 * VS Code "Install from VSIX..." or `code --install-extension <file>`. Run after package.mjs.
 * The version must match the CLI (released together).
 */

import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { zip } from './zip.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const ext = join(root, 'extensions', 'vscode');
const release = join(root, 'dist', 'release');
const manifest = JSON.parse(readFileSync(join(ext, 'package.json'), 'utf8'));
const cliVersion = JSON.parse(
  readFileSync(join(root, 'packages', 'cli', 'package.json'), 'utf8'),
).version;
if (manifest.version !== cliVersion) {
  process.stderr.write(
    `확장 버전(${manifest.version})이 CLI 버전(${cliVersion})과 다릅니다. 둘을 같이 올리세요.\n`,
  );
  process.exit(1);
}

const result = await build({
  entryPoints: [join(ext, 'src', 'extension.ts')],
  bundle: true,
  write: false,
  outfile: 'extension.js',
  platform: 'node',
  format: 'cjs',
  // The Node.js inside VS Code 1.90 (Electron 29).
  target: 'node20',
  external: ['vscode'],
  minify: false,
  legalComments: 'eof',
});
const bundle = result.outputFiles[0].contents;

const xml = (s) =>
  String(s)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');

const vsixManifest = (target) => `<?xml version="1.0" encoding="utf-8"?>
<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011" xmlns:d="http://schemas.microsoft.com/developer/vsx-schema-design/2011">
  <Metadata>
    <Identity Language="en-US" Id="${xml(manifest.name)}" Version="${xml(manifest.version)}" Publisher="${xml(manifest.publisher)}"${target ? ` TargetPlatform="${target}"` : ''} />
    <DisplayName>${xml(manifest.displayName)}</DisplayName>
    <Description xml:space="preserve">${xml(manifest.description)}</Description>
    <Tags></Tags>
    <License>extension/LICENSE.txt</License>
    <Categories>${xml(manifest.categories.join(','))}</Categories>
    <GalleryFlags>Public</GalleryFlags>
    <Properties>
      <Property Id="Microsoft.VisualStudio.Code.Engine" Value="${xml(manifest.engines.vscode)}" />
      <Property Id="Microsoft.VisualStudio.Code.ExtensionDependencies" Value="" />
      <Property Id="Microsoft.VisualStudio.Code.ExtensionPack" Value="" />
      <Property Id="Microsoft.VisualStudio.Code.ExtensionKind" Value="${xml(manifest.extensionKind.join(','))}" />
      <Property Id="Microsoft.VisualStudio.Code.LocalizedLanguages" Value="" />
      <Property Id="Microsoft.VisualStudio.Services.GitHubFlavoredMarkdown" Value="true" />
    </Properties>
  </Metadata>
  <Installation>
    <InstallationTarget Id="Microsoft.VisualStudio.Code" />
  </Installation>
  <Dependencies />
  <Assets>
    <Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true" />
    <Asset Type="Microsoft.VisualStudio.Services.Content.Details" Path="extension/README.md" Addressable="true" />
    <Asset Type="Microsoft.VisualStudio.Services.Content.License" Path="extension/LICENSE.txt" Addressable="true" />
  </Assets>
</PackageManifest>
`;

const contentTypes = `<?xml version="1.0" encoding="utf-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension=".vsixmanifest" ContentType="text/xml" />
  <Default Extension=".json" ContentType="application/json" />
  <Default Extension=".js" ContentType="application/javascript" />
  <Default Extension=".css" ContentType="text/css" />
  <Default Extension=".svg" ContentType="image/svg+xml" />
  <Default Extension=".md" ContentType="text/markdown" />
  <Default Extension=".txt" ContentType="text/plain" />
  <Default Extension=".zip" ContentType="application/zip" />
  <Default Extension=".gz" ContentType="application/gzip" />
  <Default Extension=".ps1" ContentType="text/plain" />
  <Default Extension=".sh" ContentType="text/x-sh" />
</Types>
`;

const common = [
  { path: '[Content_Types].xml', data: Buffer.from(contentTypes, 'utf8') },
  { path: 'extension/package.json', data: readFileSync(join(ext, 'package.json')) },
  { path: 'extension/README.md', data: readFileSync(join(ext, 'README.md')) },
  { path: 'extension/LICENSE.txt', data: readFileSync(join(root, 'LICENSE')) },
  { path: 'extension/dist/extension.js', data: Buffer.from(bundle) },
  ...readdirSync(join(ext, 'media')).map((f) => ({
    path: `extension/media/${f}`,
    data: readFileSync(join(ext, 'media', f)),
  })),
];

/**
 * One VSIX per platform carries that platform's release archive and installs it
 * on first use (ADR 0041); VS Code picks the matching one by TargetPlatform.
 * Without the archives (package.mjs not run yet) a VSIX without the CLI is made
 * for development.
 */
const platforms = [
  {
    target: 'win32-x64',
    archive: `Blackbear-${manifest.version}-win-x64.zip`,
    script: 'install-core.ps1',
  },
  {
    target: 'linux-x64',
    archive: `Blackbear-${manifest.version}-linux-x64.tar.gz`,
    script: 'install-core.sh',
  },
];
const sha256 = (data) => createHash('sha256').update(data).digest('hex');
const written = [];
mkdirSync(release, { recursive: true });
const withCore = platforms.every((p) => existsSync(join(release, p.archive)));
// A CLI-less VSIX of this version left from an earlier build would be published
// next to the platform ones (the mirror copies it): it goes.
if (withCore) rmSync(join(release, `Blackbear-vscode-${manifest.version}.vsix`), { force: true });
for (const p of withCore ? platforms : [{ target: undefined }]) {
  const entries = [
    { path: 'extension.vsixmanifest', data: Buffer.from(vsixManifest(p.target), 'utf8') },
    ...common,
  ];
  if (p.target) {
    const archive = readFileSync(join(release, p.archive));
    const core = {
      version: manifest.version,
      platform: p.target.split('-')[0],
      archive: p.archive,
      sha256: sha256(archive),
    };
    entries.push(
      { path: 'extension/core/core.json', data: Buffer.from(`${JSON.stringify(core, null, 2)}\n`) },
      { path: `extension/core/${p.archive}`, data: archive },
      { path: `extension/core/${p.script}`, data: readFileSync(join(ext, 'core', p.script)) },
    );
  }
  const name = `Blackbear-vscode-${manifest.version}${p.target ? `-${p.target}` : ''}.vsix`;
  writeFileSync(join(release, name), zip(entries));
  written.push(name);
  process.stdout.write(`dist/release/${name}\n`);
}

// Release checksums (package.mjs writes the file, msi.mjs adds the MSI after this).
const sumsPath = join(release, 'SHA256SUMS.txt');
if (withCore && existsSync(sumsPath)) {
  const lines = readFileSync(sumsPath, 'utf8')
    .split('\n')
    .filter((l) => l !== '' && !written.some((n) => l.endsWith(`  ${n}`)));
  for (const n of written) lines.push(`${sha256(readFileSync(join(release, n)))}  ${n}`);
  writeFileSync(sumsPath, `${lines.join('\n')}\n`);
}
