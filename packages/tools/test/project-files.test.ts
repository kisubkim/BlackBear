// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BUILTIN_SENSITIVE_PATTERNS, SensitivePathMatcher } from '@blackbear/policy';
import { MAX_STATUS_CHARS, RECENT_SESSION_RECORDS, readProjectFiles } from '@blackbear/tools';

const files = new SensitivePathMatcher(BUILTIN_SENSITIVE_PATTERNS);

function workspace(): string {
  return mkdtempSync(join(tmpdir(), 'blackbear-project-'));
}

describe('project files (ADR 0008)', () => {
  it('reads nothing from an empty workspace', async () => {
    expect(await readProjectFiles(workspace(), files)).toEqual({
      instructions: null,
      status: null,
      sessions: [],
      sessionCount: 0,
    });
  });

  it('reads the instructions, the state and the newest session records', async () => {
    const root = workspace();
    writeFileSync(join(root, 'BLACKBEAR.md'), `${String.fromCharCode(0xfeff)}# 데모\n지침`);
    mkdirSync(join(root, '.blackbear', 'sessions'), { recursive: true });
    writeFileSync(join(root, '.blackbear', 'STATUS.md'), '# 작업 상태\n');
    for (let d = 1; d <= RECENT_SESSION_RECORDS + 2; d++) {
      writeFileSync(join(root, '.blackbear', 'sessions', `2026-10-0${d}-abcd.md`), '기록');
    }
    writeFileSync(join(root, '.blackbear', 'sessions', 'notes.txt'), '무시');
    const read = await readProjectFiles(root, files);
    expect(read.instructions).toMatchObject({ path: 'BLACKBEAR.md', text: '# 데모\n지침' });
    expect(read.status?.text).toBe('# 작업 상태\n');
    expect(read.sessionCount).toBe(RECENT_SESSION_RECORDS + 2);
    expect(read.sessions).toHaveLength(RECENT_SESSION_RECORDS);
    expect(read.sessions[0]).toBe(
      `.blackbear/sessions/2026-10-0${RECENT_SESSION_RECORDS + 2}-abcd.md`,
    );
  });

  it('cuts long files and skips files the sensitive list covers', async () => {
    const root = workspace();
    mkdirSync(join(root, '.blackbear'));
    writeFileSync(join(root, '.blackbear', 'STATUS.md'), 'x'.repeat(MAX_STATUS_CHARS + 10));
    writeFileSync(join(root, 'BLACKBEAR.md'), '비밀');
    const strict = new SensitivePathMatcher([...BUILTIN_SENSITIVE_PATTERNS, 'BLACKBEAR.md']);
    const read = await readProjectFiles(root, strict);
    expect(read.instructions).toBeNull();
    expect(read.status).toMatchObject({ truncated: true, chars: MAX_STATUS_CHARS + 10 });
    expect(read.status?.text).toHaveLength(MAX_STATUS_CHARS);
  });
});
