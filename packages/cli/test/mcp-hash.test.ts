// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Io } from '@blackbear/engine';
import { parsePromptArgs } from '@blackbear/tui';
import { main } from '../src/main.js';

describe('blackbear mcp hash (ADR 0037)', () => {
  it('prints the files entry the policy wants, with absolute paths', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'bb-mcp-hash-'));
    writeFileSync(join(dir, 'server.js'), 'console.log(1)');
    let out = '';
    let err = '';
    const io: Io = {
      stdout: { write: (t: string) => (out += t) },
      stderr: { write: (t: string) => (err += t) },
      stdinIsTty: false,
      env: { BLACKBEAR_HOME: join(dir, 'home') },
      cwd: dir,
    };
    expect(await main(['mcp', 'hash', 'server.js'], io)).toBe(0);
    const json = out.slice(out.indexOf('['), out.lastIndexOf(']') + 1);
    expect(JSON.parse(json)).toEqual([
      {
        path: join(dir, 'server.js'),
        sha256: createHash('sha256').update('console.log(1)').digest('hex'),
      },
    ]);
    expect(await main(['mcp', 'hash', 'missing.js'], io)).toBe(1);
    expect(err).toContain('읽지 못했습니다');
    expect(await main(['mcp'], io)).toBe(2);
  });

  it('reads prompt arguments, quoted or not', () => {
    expect(parsePromptArgs(`focus=보안 file="src/a b.ts" n='3'`)).toEqual({
      focus: '보안',
      file: 'src/a b.ts',
      n: '3',
    });
    expect(parsePromptArgs('')).toEqual({});
  });
});
