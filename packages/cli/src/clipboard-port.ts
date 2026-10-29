// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { SensitivePathMatcher, recordAudit } from '@blackbear/policy';
import type { EffectivePolicy } from '@blackbear/policy';
import type { ImageAttachment } from '@blackbear/providers';
import {
  clipboardSupported,
  readAttachment,
  readClipboard,
  writeClipboard,
} from '@blackbear/tools';
import type { AttachmentRefusal, ClipboardContent } from '@blackbear/tools';
import type { Logger } from '@blackbear/telemetry';
import type { ClipboardPort, PastedItems } from '@blackbear/tui';

const REFUSAL_TEXT: Record<AttachmentRefusal, string> = {
  sensitive: '민감 파일이라 붙이지 않습니다',
  outside_workspace:
    '작업 폴더 밖 파일은 관리자 정책(attachments.outsideWorkspace)이 막고 있습니다',
  binary: '바이너리 파일은 붙일 수 없습니다',
  too_large: '크기 한도를 넘습니다',
  unreadable: '읽을 수 없습니다',
};

/**
 * Alt+V (Windows, WSL, Linux desktop): a screenshot becomes an image; copied files are read by
 * Blackbear itself (readAttachment): images as images, text files as text sent
 * with the message, inside or (if the admin allows) outside the workspace.
 */
export function clipboardItems(
  content: ClipboardContent,
  cwd: string,
  policy: EffectivePolicy,
  logger: Logger,
): PastedItems {
  if (content.kind === 'image') {
    return { images: [{ mime: 'image/png', data: content.data }], files: [], notes: [] };
  }
  const images: ImageAttachment[] = [];
  const files: PastedItems['files'] = [];
  const notes: string[] = [];
  const options = {
    workspaceRoot: cwd,
    files: new SensitivePathMatcher(policy.files.deny),
    outsideWorkspace: policy.attachments.outsideWorkspace,
    maxTextBytes: policy.attachments.maxTextBytes,
  };
  for (const path of content.paths) {
    const a = readAttachment(path, options);
    if (a.kind === 'refused') {
      recordAudit(logger, { type: 'attachment.refused', pathHash: a.pathHash, reason: a.reason });
      const limit =
        a.reason === 'too_large'
          ? ` (텍스트 ${Math.round(options.maxTextBytes / 1024)}KB, 이미지 약 7MB)`
          : '';
      notes.push(`${a.path}: ${REFUSAL_TEXT[a.reason]}${limit}`);
      continue;
    }
    recordAudit(logger, {
      type: 'attachment.added',
      kind: a.kind,
      pathHash: a.pathHash,
      outsideWorkspace: a.outsideWorkspace,
      bytes: a.bytes,
      masked: a.kind === 'text' ? a.masked : 0,
    });
    if (a.kind === 'image') images.push(a.image);
    else {
      files.push({ path: a.path, text: a.text });
      if (a.masked > 0) notes.push(`${a.path}: 비밀값으로 보이는 값 ${a.masked}개를 가렸습니다`);
    }
  }
  return { images, files, notes };
}

export function createClipboardPort(
  cwd: string,
  policy: EffectivePolicy,
  logger: Logger,
  platform: NodeJS.Platform = process.platform,
  env: Readonly<Record<string, string | undefined>> = process.env,
): ClipboardPort | null {
  if (!clipboardSupported(platform, env)) return null;
  return {
    read: async () => {
      const content = await readClipboard(platform, env);
      return content ? clipboardItems(content, cwd, policy, logger) : null;
    },
    write: (text) => writeClipboard(text, platform, env),
  };
}
