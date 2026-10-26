// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { estimateMessageTokens, IMAGE_TOKENS } from '@blackbear/core';
import { clipboardItems, createClipboardPort } from '../src/clipboard-port.js';

let dir = '';
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
});

describe('Alt+V clipboard items', () => {
  it('turns copied image files into images and other files into workspace paths', () => {
    dir = mkdtempSync(join(tmpdir(), 'bb-clip-'));
    mkdirSync(join(dir, 'src'));
    writeFileSync(join(dir, 'shot.JPG'), Buffer.from([1, 2, 3]));
    writeFileSync(join(dir, 'src', 'app.ts'), 'x');
    const outside = join(tmpdir(), 'elsewhere.txt');
    const items = clipboardItems(
      { kind: 'files', paths: [join(dir, 'shot.JPG'), join(dir, 'src', 'app.ts'), outside] },
      dir,
    );
    expect(items.images).toEqual([{ mime: 'image/jpeg', data: 'AQID' }]);
    expect(items.files).toEqual(['src/app.ts', outside]);
    expect(clipboardItems({ kind: 'image', data: 'AAAA' }, dir)).toEqual({
      images: [{ mime: 'image/png', data: 'AAAA' }],
      files: [],
    });
    expect(createClipboardPort(dir, 'linux')).toBeNull();
  });

  it('counts images in the context estimate', () => {
    const plain = estimateMessageTokens({ role: 'user', content: '봐' });
    const withImages = estimateMessageTokens({
      role: 'user',
      content: '봐',
      images: [
        { mime: 'image/png', data: 'A' },
        { mime: 'image/png', data: 'B' },
      ],
    });
    expect(withImages - plain).toBe(2 * IMAGE_TOKENS);
  });
});
