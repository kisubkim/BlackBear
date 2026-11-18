// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BUILTIN_SENSITIVE_PATTERNS, SensitivePathMatcher } from '@blackbear/policy';
import {
  ChangeJournal,
  createWorkcopy,
  planApply,
  removeWorkcopy,
  workcopyChanges,
} from '@blackbear/tools';

const files = new SensitivePathMatcher(BUILTIN_SENSITIVE_PATTERNS);
const signal = new AbortController().signal;

function workspace(): string {
  const dir = mkdtempSync(join(tmpdir(), 'bb-wc-ws-'));
  writeFileSync(join(dir, 'a.txt'), '하나\n둘\n');
  mkdirSync(join(dir, 'src'));
  writeFileSync(join(dir, 'src', 'b.ts'), 'export const b = 1;\n');
  writeFileSync(join(dir, '.env'), 'TOKEN=secret\n');
  writeFileSync(join(dir, '.gitignore'), 'build/\n');
  mkdirSync(join(dir, 'build'));
  writeFileSync(join(dir, 'build', 'out.js'), 'x');
  mkdirSync(join(dir, 'node_modules'));
  writeFileSync(join(dir, 'node_modules', 'm.js'), 'x');
  return dir;
}

const copyDir = (): string => join(mkdtempSync(join(tmpdir(), 'bb-wc-')), 'copy');

describe('work copies (ADR 0026)', () => {
  it('copies what a listing shows, never sensitive, ignored or dependency files', async () => {
    const ws = workspace();
    const copy = await createWorkcopy(ws, copyDir(), files, signal);
    expect(Object.keys(copy.base).sort()).toEqual(['.gitignore', 'a.txt', 'src/b.ts']);
    expect(existsSync(join(copy.root, '.env'))).toBe(false);
    expect(existsSync(join(copy.root, 'build'))).toBe(false);
    expect(existsSync(join(copy.root, 'node_modules'))).toBe(false);
    expect(readFileSync(join(copy.root, 'a.txt'), 'utf8')).toBe('하나\n둘\n');
    expect(existsSync(`${copy.root}.json`)).toBe(true);
    await removeWorkcopy(copy);
    expect(existsSync(copy.root)).toBe(false);
    expect(existsSync(`${copy.root}.json`)).toBe(false);
  });

  it('finds what the copy changed and applies it through the journal, with undo', async () => {
    const ws = workspace();
    const copy = await createWorkcopy(ws, copyDir(), files, signal);
    writeFileSync(join(copy.root, 'a.txt'), '하나\n셋\n');
    writeFileSync(join(copy.root, 'c.txt'), '새 파일\n');
    rmSync(join(copy.root, 'src', 'b.ts'));
    writeFileSync(join(copy.root, '.env'), 'TOKEN=other\n'); // sensitive: never comes back
    const changes = await workcopyChanges(copy, files, signal);
    expect(changes.map((c) => [c.path, c.kind])).toEqual([
      ['a.txt', 'modified'],
      ['c.txt', 'added'],
      ['src/b.ts', 'deleted'],
    ]);
    expect(changes[0]).toMatchObject({ added: 1, removed: 1 });

    const plan = await planApply(copy, changes, 'task_apply');
    expect(plan.changes.map((c) => [c.relative, c.created])).toEqual([
      ['a.txt', false],
      ['c.txt', true],
    ]);
    expect(plan.skipped.map((s) => s.path)).toEqual(['src/b.ts']);
    expect(plan.changes[0]?.preview.lines).toContain('+셋');

    const journal = new ChangeJournal();
    for (const c of plan.changes) await journal.apply(c);
    expect(readFileSync(join(ws, 'a.txt'), 'utf8')).toBe('하나\n셋\n');
    expect(readFileSync(join(ws, 'c.txt'), 'utf8')).toBe('새 파일\n');
    expect(readFileSync(join(ws, '.env'), 'utf8')).toBe('TOKEN=secret\n');
    expect(existsSync(join(ws, 'src', 'b.ts'))).toBe(true);
    await journal.undoLast();
    expect(existsSync(join(ws, 'c.txt'))).toBe(false);
  });

  it('never overwrites a file that changed (or appeared) in the workspace meanwhile', async () => {
    const ws = workspace();
    const copy = await createWorkcopy(ws, copyDir(), files, signal);
    writeFileSync(join(copy.root, 'a.txt'), '복사본에서 고침\n');
    writeFileSync(join(copy.root, 'c.txt'), '복사본의 새 파일\n');
    writeFileSync(join(ws, 'a.txt'), '사람이 그사이 고침\n');
    writeFileSync(join(ws, 'c.txt'), '사람이 만든 파일\n');
    const plan = await planApply(copy, await workcopyChanges(copy, files, signal), 'task_apply');
    expect(plan.changes).toEqual([]);
    expect(plan.conflicts.sort()).toEqual(['a.txt', 'c.txt']);
    expect(readFileSync(join(ws, 'a.txt'), 'utf8')).toBe('사람이 그사이 고침\n');
  });

  it('refuses a workspace over the limits', async () => {
    const ws = workspace();
    await expect(
      createWorkcopy(ws, copyDir(), files, signal, { maxFiles: 2, maxBytes: 1_000_000 }),
    ).rejects.toThrow('파일 2개 넘음');
    await expect(
      createWorkcopy(ws, copyDir(), files, signal, { maxFiles: 100, maxBytes: 10 }),
    ).rejects.toThrow('MB 넘음');
  });
});
