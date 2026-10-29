// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/**
 * Reads the system clipboard for Alt+V. The commands and scripts are fixed
 * text; nothing from the user or the model goes into them.
 *
 * - Windows and WSL: PowerShell (System.Windows.Forms needs an STA thread).
 *   It prints "IMAGE:<base64 PNG>", "FILES:<path>|<path>…" or nothing. Under
 *   WSL the Windows paths are turned into Linux paths with `wslpath`.
 * - Linux desktop: `wl-paste` (Wayland) or `xclip` (X11): a PNG image or a
 *   `text/uri-list` of copied files.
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

/** What Alt+V found: a screenshot or copied image, or files copied in a file manager. */
export type ClipboardContent = { kind: 'image'; data: string } | { kind: 'files'; paths: string[] };

type Env = Readonly<Record<string, string | undefined>>;

function run(command: string, args: string[]): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    execFile(
      command,
      args,
      { timeout: TIMEOUT_MS, maxBuffer: MAX_OUTPUT, windowsHide: true, encoding: 'buffer' },
      (error, stdout) => {
        if (error) {
          const missing = (error as NodeJS.ErrnoException).code === 'ENOENT';
          reject(new Error(missing ? `${command} 명령이 없습니다` : `${command} 실행 실패`));
          return;
        }
        resolve(stdout);
      },
    );
  });
}

async function fromPowerShell(wsl: boolean): Promise<ClipboardContent | null> {
  const out = (
    await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-STA', '-Command', SCRIPT])
  )
    .toString('utf8')
    .trim();
  if (out.startsWith('IMAGE:')) {
    const data = out.slice('IMAGE:'.length);
    return /^[A-Za-z0-9+/]+=*$/.test(data) ? { kind: 'image', data } : null;
  }
  if (!out.startsWith('FILES:')) return null;
  let paths = out
    .slice('FILES:'.length)
    .split('|')
    .filter((p) => p !== '');
  if (wsl) {
    paths = await Promise.all(
      paths.map(async (p) => (await run('wslpath', ['-u', p])).toString('utf8').trim()),
    );
  }
  return paths.length > 0 ? { kind: 'files', paths } : null;
}

/** Paths from a `text/uri-list` (file:// lines only). */
export function uriListPaths(text: string): string[] {
  const paths: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const item = line.trim();
    if (!item.startsWith('file://')) continue;
    try {
      paths.push(fileURLToPath(item, { windows: false }));
    } catch {
      // Not a local file address.
    }
  }
  return paths;
}

async function fromDesktop(wayland: boolean): Promise<ClipboardContent | null> {
  const read = (type: string): Promise<Buffer> =>
    wayland
      ? run('wl-paste', ['--no-newline', '--type', type])
      : run('xclip', ['-selection', 'clipboard', '-t', type, '-o']);
  const types = (
    await (wayland
      ? run('wl-paste', ['--list-types'])
      : run('xclip', ['-selection', 'clipboard', '-t', 'TARGETS', '-o']))
  )
    .toString('utf8')
    .split(/\r?\n/)
    .map((t) => t.trim());
  if (types.includes('image/png')) {
    const data = (await read('image/png')).toString('base64');
    return data === '' ? null : { kind: 'image', data };
  }
  if (types.includes('text/uri-list')) {
    const paths = uriListPaths((await read('text/uri-list')).toString('utf8'));
    return paths.length > 0 ? { kind: 'files', paths } : null;
  }
  return null;
}

/** Whether Alt+V can read the clipboard here. */
export function clipboardSupported(platform: NodeJS.Platform, env: Env): boolean {
  if (platform === 'win32') return true;
  if (platform !== 'linux') return false;
  return Boolean(env['WSL_DISTRO_NAME'] || env['WAYLAND_DISPLAY'] || env['DISPLAY']);
}

/** Reads the clipboard; null when it holds neither an image nor files. */
export function readClipboard(
  platform: NodeJS.Platform = process.platform,
  env: Env = process.env,
): Promise<ClipboardContent | null> {
  if (platform === 'win32') return fromPowerShell(false);
  if (env['WSL_DISTRO_NAME']) return fromPowerShell(true);
  return fromDesktop(Boolean(env['WAYLAND_DISPLAY']));
}

/** Feeds `input` to a command's standard input (copying to the clipboard). */
function runWithInput(command: string, args: string[], input: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = execFile(command, args, { timeout: TIMEOUT_MS, windowsHide: true }, (error) => {
      if (!error) resolve();
      else if ((error as NodeJS.ErrnoException).code === 'ENOENT')
        reject(new Error(`${command} 명령이 없습니다`));
      else reject(new Error(`${command} 실행 실패`));
    });
    child.stdin?.end(input);
  });
}

/**
 * The text goes to PowerShell as base64 (plain ASCII on standard input), so no
 * console code page can garble Korean; it is decoded as UTF-8 there.
 */
const WRITE_SCRIPT =
  '$b = [Console]::In.ReadToEnd(); Set-Clipboard -Value ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($b.Trim())))';

/** Puts text on the system clipboard (Windows and WSL: PowerShell; Linux: wl-copy or xclip). */
export async function writeClipboard(
  text: string,
  platform: NodeJS.Platform = process.platform,
  env: Env = process.env,
): Promise<void> {
  if (platform === 'win32' || env['WSL_DISTRO_NAME']) {
    await runWithInput(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-STA', '-Command', WRITE_SCRIPT],
      Buffer.from(text, 'utf8').toString('base64'),
    );
    return;
  }
  if (env['WAYLAND_DISPLAY']) await runWithInput('wl-copy', [], text);
  else await runWithInput('xclip', ['-selection', 'clipboard', '-i'], text);
}
