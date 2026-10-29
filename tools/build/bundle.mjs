// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

/**
 * Release bundle: the whole CLI (all workspace packages and dependencies) in
 * one ES module, `dist/release/blackbear.mjs`, run with `node blackbear.mjs`.
 * Run `npm run build` first; this bundles the compiled output.
 *
 * - Ink loads react-devtools-core only when DEV=true; the bundle replaces it
 *   with an empty module so it is never required at run time.
 * - The version is fixed at build time (no package.json next to the bundle).
 * - Third-party notices and the copyright file are copied next to the bundle;
 *   the bundle contains third-party code, so they must travel with it.
 */

import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { INK_PATCH_FILE, patchInkSource } from './ink-patch.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const out = join(root, 'dist', 'release');
const entry = join(root, 'packages', 'cli', 'dist', 'bin.js');
if (!existsSync(entry)) {
  process.stderr.write('packages/cli/dist/bin.js가 없습니다. 먼저 npm run build를 실행하세요.\n');
  process.exit(1);
}
const version = JSON.parse(
  readFileSync(join(root, 'packages', 'cli', 'package.json'), 'utf8'),
).version;

mkdirSync(out, { recursive: true });
const stub = join(out, '.devtools-stub.mjs');
writeFileSync(stub, 'export default { initialize() {}, connectToDevTools() {} };\n');

await build({
  entryPoints: [entry],
  outfile: join(out, 'blackbear.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  minify: false,
  legalComments: 'eof',
  alias: { 'react-devtools-core': stub },
  define: {
    __BLACKBEAR_VERSION__: JSON.stringify(version),
    // React in production mode: the development build records every render with
    // performance.measure(), which Node keeps until cleared (memory grew each turn).
    'process.env.NODE_ENV': '"production"',
  },
  // Ink caches bounded in memory (ink-patch.mjs); node_modules stays as installed.
  plugins: [
    {
      name: 'ink-cache-bound',
      setup(b) {
        b.onLoad({ filter: INK_PATCH_FILE }, (args) => {
          const patched = patchInkSource(args.path, readFileSync(args.path, 'utf8'));
          return patched === null ? undefined : { contents: patched, loader: 'js' };
        });
      },
    },
  ],
  // Bundled CommonJS dependencies still call require() for Node built-ins.
  banner: {
    js: "import { createRequire as __bbCreateRequire } from 'node:module'; const require = __bbCreateRequire(import.meta.url);",
  },
  logLevel: 'warning',
}).finally(() => rmSync(stub, { force: true }));

for (const file of ['COPYRIGHT', 'THIRD_PARTY_NOTICES.txt']) {
  const from = join(root, file);
  if (existsSync(from)) copyFileSync(from, join(out, file));
  else process.stderr.write(`경고: ${file}이 없습니다(npm run notices로 생성).\n`);
}
process.stdout.write(`dist/release/blackbear.mjs (v${version})\n`);
