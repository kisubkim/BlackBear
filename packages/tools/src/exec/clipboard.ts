// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { execFile } from 'node:child_process';

/**
 * Reads the Windows clipboard through PowerShell (System.Windows.Forms needs
 * an STA thread). The script is fixed text; nothing from the user or the
 * model goes into it. It prints "IMAGE:<base64 PNG>", "FILES:<path>|<path>…"
 * or nothing.
 */
const SCRIPT = [
  'Add-Type -AssemblyName System.Windows.Forms',
  'Add-Type -AssemblyName System.Drawing',
  '$img = [System.Windows.Forms.Clipboard]::GetImage()',
  'if ($img -ne $null) {',
  '  $ms = New-Object System.IO.MemoryStream',
  '  $img.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)',
  '  [Console]::Out.Write("IMAGE:" + [Convert]::ToBase64String($ms.ToArray()))',
  '} else {',
  '  $files = [System.Windows.Forms.Clipboard]::GetFileDropList()',
  '  if ($files.Count -gt 0) { [Console]::Out.Write("FILES:" + ($files -join "|")) }',
  '}',
].join('; ');

const TIMEOUT_MS = 10_000;
const MAX_OUTPUT = 16 * 1024 * 1024;

/** What Alt+V found: a screenshot or copied image, or files copied in Explorer. */
export type ClipboardContent = { kind: 'image'; data: string } | { kind: 'files'; paths: string[] };

/** Reads the Windows clipboard; null when it holds neither an image nor files. */
export function readClipboard(): Promise<ClipboardContent | null> {
  return new Promise((resolve, reject) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-STA', '-Command', SCRIPT],
      { timeout: TIMEOUT_MS, maxBuffer: MAX_OUTPUT, windowsHide: true },
      (error, stdout) => {
        if (error) {
          reject(error);
          return;
        }
        const out = stdout.trim();
        if (out.startsWith('IMAGE:')) {
          const data = out.slice('IMAGE:'.length);
          resolve(/^[A-Za-z0-9+/]+=*$/.test(data) ? { kind: 'image', data } : null);
        } else if (out.startsWith('FILES:')) {
          const paths = out
            .slice('FILES:'.length)
            .split('|')
            .filter((p) => p !== '');
          resolve(paths.length > 0 ? { kind: 'files', paths } : null);
        } else {
          resolve(null);
        }
      },
    );
  });
}
