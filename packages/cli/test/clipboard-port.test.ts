// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { estimateMessageTokens, IMAGE_TOKENS } from '@blackbear/core';
import { Logger, MemorySink } from '@blackbear/telemetry';
import { clipboardItems, createClipboardPort } from '../src/clipboard-port.js';
import { policyFrom } from '../../policy/test/helpers.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function temp(): string {
  const d = mkdtempSync(join(tmpdir(), 'bb-clip-'));
  dirs.push(d);
  return d;
}

describe('Alt+V attachments', () => {
  it('reads files inside and outside the workspace, refusing sensitive, binary and large ones', () => {
    const work = temp();
    const outside = temp();
    mkdirSync(join(work, 'src'));
    writeFileSync(join(work, 'src', 'app.ts'), 'export const a = 1;\n');
    writeFileSync(join(work, 'shot.JPG'), Buffer.from([1, 2, 3]));
    writeFileSync(
      join(outside, 'server.log'),
      'token ghp_abcdefghijklmnopqrstuvwxyz0123456789 끝\n',
    );
    writeFileSync(join(outside, '.env'), 'A=1\n');
    writeFileSync(join(outside, 'data.bin'), Buffer.from([0, 1, 2]));
    writeFileSync(join(outside, 'big.txt'), 'x'.repeat(3 * 1024));
    const sink = new MemorySink();
    const policy = policyFrom({ schemaVersion: 3 }, { attachments: { maxTextKB: 2 } });
    const items = clipboardItems(
      {
        kind: 'files',
        paths: [
          join(work, 'src', 'app.ts'),
          join(work, 'shot.JPG'),
          join(outside, 'server.log'),
          join(outside, '.env'),
          join(outside, 'data.bin'),
          join(outside, 'big.txt'),
        ],
      },
      work,
      policy,
      new Logger({ level: 'info', sink }),
    );
    expect(items.images).toEqual([{ mime: 'image/jpeg', data: 'AQID' }]);
    expect(items.files.map((f) => f.path)).toEqual(['src/app.ts', join(outside, 'server.log')]);
    expect(items.files[1]?.text).not.toContain('ghp_abcdefghijklmnopqrstuvwxyz0123456789');
    expect(items.notes.join('\n')).toMatch(/\.env: 민감 파일/);
    expect(items.notes.join('\n')).toMatch(/data\.bin: 바이너리/);
    expect(items.notes.join('\n')).toMatch(/big\.txt: 크기 한도를 넘습니다 \(텍스트 2KB/);
    expect(items.notes.join('\n')).toMatch(/server\.log: 비밀값으로 보이는 값 1개/);
    // The audit log has hashes, never the paths.
    const logs = JSON.stringify(sink.records);
    expect(logs).toContain('security.attachment.added');
    expect(logs).toContain('security.attachment.refused');
    expect(logs).not.toContain('server.log');

    // The admin can keep attachments inside the workspace.
    const closed = clipboardItems(
      { kind: 'files', paths: [join(outside, 'server.log')] },
      work,
      policyFrom({ schemaVersion: 3, attachments: { outsideWorkspace: false } }),
      Logger.silent(),
    );
    expect(closed.files).toEqual([]);
    expect(closed.notes[0]).toContain('attachments.outsideWorkspace');
    expect(createClipboardPort(work, policy, Logger.silent(), 'linux', {})).toBeNull();
    expect(
      createClipboardPort(work, policy, Logger.silent(), 'linux', { WAYLAND_DISPLAY: 'wayland-0' }),
    ).not.toBeNull();
    expect(createClipboardPort(work, policy, Logger.silent(), 'darwin', {})).toBeNull();
  });

  it('caps the user size limit at the admin limit', () => {
    const policy = policyFrom(
      { schemaVersion: 3, attachments: { maxTextKB: 100 } },
      { attachments: { maxTextKB: 1024 } },
    );
    expect(policy.attachments).toEqual({ outsideWorkspace: true, maxTextBytes: 100 * 1024 });
    expect(policyFrom(null).attachments.outsideWorkspace).toBe(false);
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

describe('Linux clipboard file lists', () => {
  it('takes local file addresses from a text/uri-list', async () => {
    const { uriListPaths } = await import('@blackbear/tools');
    const list = ['# comment', 'file:///home/me/a%20b.txt', 'https://example.com/x', ''].join(
      '\r\n',
    );
    const paths = uriListPaths(list);
    expect(paths).toEqual(['/home/me/a b.txt']);
  });
});
