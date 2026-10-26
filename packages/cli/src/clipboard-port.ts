// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { readFileSync, statSync } from 'node:fs';
import { extname, isAbsolute, relative, sep } from 'node:path';
import type { ImageAttachment, ImageMime } from '@blackbear/providers';
import { readClipboard } from '@blackbear/tools';
import type { ClipboardContent } from '@blackbear/tools';
import type { ClipboardPort } from '@blackbear/tui';

const IMAGE_TYPES: Readonly<Record<string, ImageMime>> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
};
/** Larger image files are passed on as files instead. */
const MAX_IMAGE_BYTES = 7_000_000;

/**
 * Alt+V (Windows): a screenshot becomes an image; copied image files are read
 * and sent as images; other copied files become paths (relative inside the
 * workspace) that the model opens with read_file, under the usual checks.
 */
export function clipboardItems(
  content: ClipboardContent,
  cwd: string,
): { images: ImageAttachment[]; files: string[] } {
  if (content.kind === 'image')
    return { images: [{ mime: 'image/png', data: content.data }], files: [] };
  const images: ImageAttachment[] = [];
  const files: string[] = [];
  for (const path of content.paths) {
    const mime = IMAGE_TYPES[extname(path).toLowerCase()];
    if (mime) {
      try {
        const stat = statSync(path);
        if (stat.isFile() && stat.size <= MAX_IMAGE_BYTES) {
          images.push({ mime, data: readFileSync(path).toString('base64') });
          continue;
        }
      } catch {
        // Unreadable: passed on as a path like any other file.
      }
    }
    const rel = relative(cwd, path);
    files.push(
      rel !== '' && !rel.startsWith('..') && !isAbsolute(rel) ? rel.split(sep).join('/') : path,
    );
  }
  return { images, files };
}

export function createClipboardPort(
  cwd: string,
  platform: NodeJS.Platform = process.platform,
): ClipboardPort | null {
  if (platform !== 'win32') return null;
  return {
    read: async () => {
      const content = await readClipboard();
      return content ? clipboardItems(content, cwd) : null;
    },
  };
}
