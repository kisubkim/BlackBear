// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openWithDefaultApp } from '@blackbear/tools';
import type { DiagramPort } from '@blackbear/tui';

/**
 * `/diagram`: the exact Mermaid picture in the browser. The page is written to
 * ~/.blackbear/diagrams with mermaid.js (MIT) inside it and a content policy
 * that allows no network at all, so the diagram never leaves the PC. Mermaid
 * runs with securityLevel "strict" (no scripts or HTML from the diagram).
 */

const KEEP = 20;

/** mermaid.min.js: next to the release bundle (assets/), else from node_modules. */
export function mermaidScriptPath(): string | null {
  const bundled = join(dirname(fileURLToPath(import.meta.url)), 'assets', 'mermaid.min.js');
  if (existsSync(bundled)) return bundled;
  try {
    return createRequire(import.meta.url).resolve('mermaid/dist/mermaid.min.js');
  } catch {
    return null;
  }
}

const escapeHtml = (text: string): string =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

export function diagramHtml(source: string, script: string, title: string): string {
  // A "</script" inside the library would end the inline script early.
  const safeScript = script.replaceAll('</script', '<\\/script');
  return [
    '<!doctype html>',
    '<html lang="ko">',
    '<head>',
    '<meta charset="utf-8">',
    // No network: images, fonts and styles only from the page itself.
    "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:\">",
    `<title>${escapeHtml(title)}</title>`,
    '<style>body{font-family:"Malgun Gothic",sans-serif;margin:24px;background:#fafafa}pre.mermaid{background:#fff;padding:16px;border:1px solid #ddd;border-radius:8px}</style>',
    '</head>',
    '<body>',
    `<pre class="mermaid">${escapeHtml(source)}</pre>`,
    `<script>${safeScript}</script>`,
    "<script>mermaid.initialize({ startOnLoad: true, securityLevel: 'strict' });</script>",
    '</body>',
    '</html>',
    '',
  ].join('\n');
}

export function createDiagramPort(home: string): DiagramPort | null {
  const scriptPath = mermaidScriptPath();
  if (!scriptPath) return null;
  const dir = join(home, 'diagrams');
  return {
    open: async (source) => {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const stamp = new Date()
        .toISOString()
        .replace(/[-:]/g, '')
        .replace(/\..*$/, '')
        .replace('T', '-');
      const path = join(dir, `diagram-${stamp}.html`);
      writeFileSync(
        path,
        diagramHtml(source, readFileSync(scriptPath, 'utf8'), `흑곰 그림 ${stamp}`),
        {
          mode: 0o600,
        },
      );
      // Only the latest pages are kept.
      const pages = readdirSync(dir)
        .filter((f) => /^diagram-\d{8}-\d{6}\.html$/.test(f))
        .sort();
      for (const old of pages.slice(0, Math.max(0, pages.length - KEEP))) {
        rmSync(join(dir, old), { force: true });
      }
      await openWithDefaultApp(path);
      return path;
    },
  };
}
