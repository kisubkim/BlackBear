// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { createHash } from 'node:crypto';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { extname, isAbsolute, relative, resolve, sep } from 'node:path';
import { maskSecrets } from '@blackbear/shared';
import type { SensitivePathMatcher } from '@blackbear/policy';
import type { ImageAttachment, ImageMime } from '@blackbear/providers';
import { isBinary } from './workspace.js';

/**
 * Files the user pastes with Alt+V. Blackbear reads them itself (the user
 * chose them), so a file outside the workspace can be attached when the admin
 * allows it. Sensitive files, binary files and files over the size limit are
 * refused wherever they are; secrets in text are masked as in read_file.
 */

const IMAGE_TYPES: Readonly<Record<string, ImageMime>> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
};
export const MAX_IMAGE_BYTES = 7_000_000;

export type AttachmentRefusal =
  'sensitive' | 'outside_workspace' | 'binary' | 'too_large' | 'unreadable';

export type Attachment =
  | {
      kind: 'text';
      /** Shown and sent: relative inside the workspace, absolute outside. */
      path: string;
      text: string;
      bytes: number;
      masked: number;
      outsideWorkspace: boolean;
      pathHash: string;
    }
  | {
      kind: 'image';
      path: string;
      image: ImageAttachment;
      bytes: number;
      outsideWorkspace: boolean;
      pathHash: string;
    }
  | { kind: 'refused'; path: string; reason: AttachmentRefusal; pathHash: string };

export interface AttachmentOptions {
  workspaceRoot: string;
  files: SensitivePathMatcher;
  outsideWorkspace: boolean;
  maxTextBytes: number;
}

export function pathHash(path: string): string {
  return createHash('sha256').update(path).digest('hex').slice(0, 12);
}

export function readAttachment(rawPath: string, options: AttachmentOptions): Attachment {
  const absolute = resolve(options.workspaceRoot, rawPath);
  const hash = pathHash(absolute);
  let real: string;
  try {
    real = realpathSync(absolute);
  } catch {
    return { kind: 'refused', path: absolute, reason: 'unreadable', pathHash: hash };
  }
  const root = (() => {
    try {
      return realpathSync(options.workspaceRoot);
    } catch {
      return resolve(options.workspaceRoot);
    }
  })();
  const rel = relative(root, real);
  const inside = rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
  const shown = inside ? rel.split(sep).join('/') : real;
  const refuse = (reason: AttachmentRefusal): Attachment => ({
    kind: 'refused',
    path: shown,
    reason,
    pathHash: hash,
  });
  // Both the given path and where it really points are checked (symbolic links).
  for (const candidate of [absolute, real]) {
    const r = relative(root, candidate);
    const within = r !== '' && !r.startsWith('..') && !isAbsolute(r);
    if (options.files.match(within ? r : candidate) !== null) return refuse('sensitive');
  }
  if (!inside && !options.outsideWorkspace) return refuse('outside_workspace');
  let size: number;
  try {
    const stat = statSync(real);
    if (!stat.isFile()) return refuse('unreadable');
    size = stat.size;
  } catch {
    return refuse('unreadable');
  }
  const mime = IMAGE_TYPES[extname(real).toLowerCase()];
  if (mime) {
    if (size > MAX_IMAGE_BYTES) return refuse('too_large');
    return {
      kind: 'image',
      path: shown,
      image: { mime, data: readFileSync(real).toString('base64') },
      bytes: size,
      outsideWorkspace: !inside,
      pathHash: hash,
    };
  }
  if (size > options.maxTextBytes) return refuse('too_large');
  const buffer = readFileSync(real);
  if (isBinary(buffer)) return refuse('binary');
  const masked = maskSecrets(buffer.toString('utf8'));
  return {
    kind: 'text',
    path: shown,
    text: masked.text,
    bytes: size,
    masked: masked.count,
    outsideWorkspace: !inside,
    pathHash: hash,
  };
}

/** How an attached text file is put into the message sent to the model. */
export function attachmentBlock(path: string, text: string): string {
  return `<첨부 파일: ${path}>\n${text}${text.endsWith('\n') ? '' : '\n'}</첨부 파일>`;
}
