// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { execFile } from 'node:child_process';

/**
 * Reads a clipboard image through Windows PowerShell (System.Windows.Forms
 * needs an STA thread). The script is fixed text; nothing from the user or the
 * model goes into it. Prints base64 PNG, or nothing when there is no image.
 */
const SCRIPT = [
  'Add-Type -AssemblyName System.Windows.Forms',
  'Add-Type -AssemblyName System.Drawing',
  '$img = [System.Windows.Forms.Clipboard]::GetImage()',
  'if ($img -ne $null) {',
  '  $ms = New-Object System.IO.MemoryStream',
  '  $img.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)',
  '  [Console]::Out.Write([Convert]::ToBase64String($ms.ToArray()))',
  '}',
].join('; ');

const TIMEOUT_MS = 10_000;
const MAX_OUTPUT = 16 * 1024 * 1024;

/** Base64 PNG from the Windows clipboard, or null when it holds no image. */
export function readClipboardImage(): Promise<string | null> {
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
        const data = stdout.trim();
        resolve(/^[A-Za-z0-9+/]+=*$/.test(data) ? data : null);
      },
    );
  });
}
