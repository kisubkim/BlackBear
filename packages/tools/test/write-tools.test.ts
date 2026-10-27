// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { BUILTIN_SENSITIVE_PATTERNS, SensitivePathMatcher } from '@blackbear/policy';
import { ErrorCode } from '@blackbear/shared';
import {
  ChangeJournal,
  applyEdits,
  createFileTool,
  editFileTool,
  lineDiff,
  readFileTool,
  sha256,
} from '@blackbear/tools';
import type { PreparedCall, Tool, ToolContext } from '@blackbear/tools';

let root: string;
let backups: string;
let ctx: ToolContext;
let journal: ChangeJournal;

function write(path: string, content: string | Buffer): void {
  mkdirSync(join(root, path, '..'), { recursive: true });
  writeFileSync(join(root, path), content);
}

const read = (path: string): string => readFileSync(join(root, path), 'utf8');

async function prepare(tool: Tool, args: unknown): Promise<PreparedCall> {
  const prepared = await tool.prepare?.(args, ctx);
  if (!prepared) throw new Error('tool has no prepare');
  return prepared;
}

async function failure(promise: Promise<unknown>): Promise<{ code: string; message: string }> {
  try {
    await promise;
    return { code: 'no error', message: '' };
  } catch (err) {
    const e = err as { code?: string; message?: string };
    return { code: e.code ?? 'unknown', message: e.message ?? '' };
  }
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'blackbear-write-'));
  backups = mkdtempSync(join(tmpdir(), 'blackbear-backup-'));
  journal = new ChangeJournal({ backupDir: join(backups, 'run') });
  ctx = {
    signal: new AbortController().signal,
    workspaceRoot: root,
    files: new SensitivePathMatcher(BUILTIN_SENSITIVE_PATTERNS),
    opId: 'op_test',
    changes: journal,
  };
  write('src/app.ts', 'const a = 1;\nconst b = 2;\nconst c = 3;\n');
});

describe('lineDiff', () => {
  it('shows changed lines with context and counts', () => {
    const before = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10'].join('\n') + '\n';
    const after = before.replace('5\n', 'five\n');
    const diff = lineDiff(before, after);
    expect(diff).toMatchObject({ added: 1, removed: 1 });
    expect(diff.lines).toEqual([
      '@@ -2,7 +2,7 @@',
      ' 2',
      ' 3',
      ' 4',
      '-5',
      '+five',
      ' 6',
      ' 7',
      ' 8',
    ]);
  });

  it('shows a new file as all added', () => {
    expect(lineDiff('', 'a\nb\n').lines).toEqual(['@@ -0,0 +1,2 @@', '+a', '+b']);
  });

  it('splits distant changes into separate hunks', () => {
    const lines = Array.from({ length: 30 }, (_, i) => `line ${i}`);
    const after = [...lines];
    after[2] = 'changed 2';
    after[25] = 'changed 25';
    const diff = lineDiff(lines.join('\n'), after.join('\n'));
    expect(diff.lines.filter((l) => l.startsWith('@@'))).toHaveLength(2);
  });
});

describe('applyEdits', () => {
  it('replaces text that occurs exactly once, in order', () => {
    expect(
      applyEdits('a b c', [
        { oldText: 'a', newText: 'x' },
        { oldText: 'x b', newText: 'y' },
      ]),
    ).toBe('y c');
  });

  it('keeps CRLF line breaks of a CRLF file', () => {
    const result = applyEdits('one\r\ntwo\r\nthree\r\n', [
      { oldText: 'one\ntwo', newText: 'one\nTWO\nextra' },
    ]);
    expect(result).toBe('one\r\nTWO\r\nextra\r\nthree\r\n');
  });

  it('refuses missing, repeated, empty and no-op search strings', () => {
    expect(() => applyEdits('abc', [{ oldText: 'zz', newText: 'y' }])).toThrow('찾지 못했습니다');
    expect(() => applyEdits('aa', [{ oldText: 'a', newText: 'b' }])).toThrow('여러 번');
    expect(() => applyEdits('abc', [{ oldText: '', newText: 'b' }])).toThrow('비어');
    expect(() => applyEdits('abc', [{ oldText: 'a', newText: 'a' }])).toThrow('같습니다');
  });
});

describe('create_file', () => {
  it('prepares a preview without touching the disk, then writes on run', async () => {
    const prepared = await prepare(createFileTool, {
      path: 'docs/new.md',
      content: '# 제목\n본문\n',
    });
    expect(prepared.preview).toMatchObject({
      path: 'docs/new.md',
      created: true,
      added: 2,
      removed: 0,
    });
    expect(existsSync(join(root, 'docs'))).toBe(false);
    expect(await prepared.run()).toContain('만들었습니다');
    expect(read('docs/new.md')).toBe('# 제목\n본문\n');
    expect(journal.list()).toHaveLength(1);
  });

  it('never overwrites an existing file', async () => {
    expect(
      (await failure(prepare(createFileTool, { path: 'src/app.ts', content: 'x' }))).message,
    ).toContain('이미 있는 파일');
    // Created by someone else between the preview and the write: a conflict, nothing written.
    const prepared = await prepare(createFileTool, { path: 'late.txt', content: 'mine' });
    write('late.txt', 'theirs');
    expect((await failure(prepared.run())).code).toBe(ErrorCode.FileConflict);
    expect(read('late.txt')).toBe('theirs');
  });

  it.each([
    ['.env', ErrorCode.PolicyFileDenied],
    ['config/.env.local', ErrorCode.PolicyFileDenied],
    ['keys/server.PEM', ErrorCode.PolicyFileDenied],
    ['.git/config', ErrorCode.PolicyFileDenied],
    ['.GIT/hooks/pre-commit', ErrorCode.PolicyFileDenied],
    ['node_modules/pkg/index.js', ErrorCode.ToolFailed],
    ['packages/a/node_modules/x.js', ErrorCode.ToolFailed],
    ['../outside.txt', ErrorCode.ToolFailed],
    ['src/../../outside.txt', ErrorCode.ToolFailed],
  ])('refuses to write %s', async (path, code) => {
    expect((await failure(prepare(createFileTool, { path, content: 'x' }))).code).toBe(code);
  });

  it('refuses absolute paths outside the workspace', async () => {
    const outside = join(tmpdir(), 'blackbear-outside.txt');
    expect((await failure(prepare(createFileTool, { path: outside, content: 'x' }))).code).toBe(
      ErrorCode.ToolFailed,
    );
    expect(existsSync(outside)).toBe(false);
  });

  it('refuses content over the size limit', async () => {
    const big = 'x'.repeat(64 * 1024 + 1);
    expect((await failure(prepare(createFileTool, { path: 'big.txt', content: big }))).code).toBe(
      ErrorCode.ToolArgsInvalid,
    );
  });
});

describe('edit_file', () => {
  it('shows the real change in the preview and writes it on run', async () => {
    const prepared = await prepare(editFileTool, {
      path: 'src/app.ts',
      old_string: 'const b = 2;',
      new_string: 'const b = 20;',
    });
    expect(prepared.preview?.lines).toContain('-const b = 2;');
    expect(prepared.preview?.lines).toContain('+const b = 20;');
    expect(prepared.grantKey).toBe('write:src/app.ts');
    expect(read('src/app.ts')).toContain('const b = 2;'); // not yet written
    await prepared.run();
    expect(read('src/app.ts')).toBe('const a = 1;\nconst b = 20;\nconst c = 3;\n');
  });

  it('applies several edits in one call', async () => {
    await editFileTool.execute(
      {
        path: 'src/app.ts',
        edits: [
          { old_string: 'const a = 1;', new_string: 'let a = 1;' },
          { old_string: 'const c = 3;\n', new_string: '' },
        ],
      },
      ctx,
    );
    expect(read('src/app.ts')).toBe('let a = 1;\nconst b = 2;\n');
  });

  it('keeps a UTF-8 BOM and CRLF line breaks', async () => {
    write('win.txt', Buffer.from('﻿첫째\r\n둘째\r\n', 'utf8'));
    await editFileTool.execute({ path: 'win.txt', old_string: '둘째', new_string: '셋째' }, ctx);
    expect(readFileSync(join(root, 'win.txt'))).toEqual(Buffer.from('﻿첫째\r\n셋째\r\n', 'utf8'));
  });

  it('refuses binary files and missing files', async () => {
    write('bin.dat', Buffer.from([0x61, 0x00, 0x62]));
    expect(
      (await failure(prepare(editFileTool, { path: 'bin.dat', old_string: 'a', new_string: 'b' })))
        .message,
    ).toContain('바이너리');
    expect(
      (await failure(prepare(editFileTool, { path: 'nope.ts', old_string: 'a', new_string: 'b' })))
        .message,
    ).toContain('create_file');
  });

  it('refuses an edit when the file changed after the model last read it', async () => {
    await readFileTool.execute({ path: 'src/app.ts' }, ctx);
    write('src/app.ts', 'const a = 1;\nconst b = 2; // edited by a person\nconst c = 3;\n');
    const result = await failure(
      prepare(editFileTool, { path: 'src/app.ts', old_string: 'const a = 1;', new_string: 'x' }),
    );
    expect(result.code).toBe(ErrorCode.FileConflict);
    expect(result.message).toContain('다시 읽');
    // Reading again clears it.
    await readFileTool.execute({ path: 'src/app.ts' }, ctx);
    await editFileTool.execute(
      { path: 'src/app.ts', old_string: 'const a = 1;', new_string: 'x' },
      ctx,
    );
    expect(read('src/app.ts').startsWith('x\n')).toBe(true);
  });

  it('does not write when the file changes while the approval is open', async () => {
    const prepared = await prepare(editFileTool, {
      path: 'src/app.ts',
      old_string: 'const a = 1;',
      new_string: 'const a = 100;',
    });
    write('src/app.ts', 'changed meanwhile\n');
    expect((await failure(prepared.run())).code).toBe(ErrorCode.FileConflict);
    expect(read('src/app.ts')).toBe('changed meanwhile\n');
    expect(journal.list()).toHaveLength(0);
    expect(existsSync(join(backups, 'run'))).toBe(false);
  });

  it('allows consecutive edits of a file it wrote itself', async () => {
    await readFileTool.execute({ path: 'src/app.ts' }, ctx);
    await editFileTool.execute(
      { path: 'src/app.ts', old_string: 'const a', new_string: 'let a' },
      ctx,
    );
    await editFileTool.execute(
      { path: 'src/app.ts', old_string: 'const b', new_string: 'let b' },
      ctx,
    );
    expect(read('src/app.ts')).toContain('let b = 2;');
  });

  it('refuses writing through a symbolic link', async (context) => {
    write('real.txt', 'real');
    try {
      symlinkSync(join(root, 'real.txt'), join(root, 'link.txt'), 'file');
    } catch {
      context.skip(); // Windows without Developer Mode cannot create links
    }
    const result = await failure(
      prepare(editFileTool, { path: 'link.txt', old_string: 'real', new_string: 'x' }),
    );
    expect(result.message).toContain('심볼릭 링크');
  });

  it('refuses a new file inside a linked folder that points outside the workspace', async (context) => {
    const outside = mkdtempSync(join(tmpdir(), 'blackbear-elsewhere-'));
    try {
      symlinkSync(outside, join(root, 'escape'), 'junction');
    } catch {
      context.skip();
    }
    const result = await failure(
      prepare(createFileTool, { path: 'escape/evil.txt', content: 'x' }),
    );
    expect(result.message).toContain('작업 디렉터리 밖');
    expect(readdirSync(outside)).toEqual([]);
  });

  it('needs a change journal', async () => {
    const withoutJournal: ToolContext = { ...ctx };
    delete withoutJournal.changes;
    await expect(
      editFileTool.execute(
        { path: 'src/app.ts', old_string: 'a', new_string: 'b' },
        withoutJournal,
      ),
    ).rejects.toThrow('쓸 수 없습니다');
  });
});

describe('undo', () => {
  it('restores the original from the backup', async () => {
    const original = read('src/app.ts');
    await editFileTool.execute(
      { path: 'src/app.ts', old_string: 'const b = 2;', new_string: 'X' },
      ctx,
    );
    const files = readdirSync(join(backups, 'run'));
    expect(files).toEqual(['0001']);
    expect(readFileSync(join(backups, 'run', '0001'), 'utf8')).toBe(original);
    if (process.platform !== 'win32') {
      expect(statSync(join(backups, 'run', '0001')).mode & 0o777).toBe(0o600);
    }
    const record = await journal.undoLast();
    expect(record.relative).toBe('src/app.ts');
    expect(read('src/app.ts')).toBe(original);
    expect(await journal.state(record)).toBe('undone');
    await expect(journal.undoLast()).rejects.toMatchObject({ code: ErrorCode.UndoRefused });
  });

  it('deletes a file it created', async () => {
    await createFileTool.execute({ path: 'tmp/new.txt', content: 'x' }, ctx);
    await journal.undoLast();
    expect(existsSync(join(root, 'tmp/new.txt'))).toBe(false);
  });

  it('refuses when a person changed the file after Blackbear wrote it', async () => {
    await editFileTool.execute(
      { path: 'src/app.ts', old_string: 'const b = 2;', new_string: 'X' },
      ctx,
    );
    write('src/app.ts', 'a person rewrote this\n');
    const [record] = journal.list();
    expect(record && (await journal.state(record))).toBe('modified');
    await expect(journal.undoLast()).rejects.toMatchObject({ code: ErrorCode.UndoRefused });
    expect(read('src/app.ts')).toBe('a person rewrote this\n');
  });

  it('keeps originals in memory without a backup folder', async () => {
    const memoryJournal = new ChangeJournal();
    const local = { ...ctx, changes: memoryJournal };
    const original = read('src/app.ts');
    await editFileTool.execute(
      { path: 'src/app.ts', old_string: 'const a', new_string: 'let a' },
      local,
    );
    await memoryJournal.undoLast();
    expect(read('src/app.ts')).toBe(original);
    expect(sha256(read('src/app.ts'))).toBe(sha256(original));
  });

  it('lets go of the oldest in-memory originals past the memory limit', async () => {
    const memoryJournal = new ChangeJournal({ maxMemoryBytes: 3_000 });
    const local = { ...ctx, changes: memoryJournal };
    // Each original is a little over a third of the limit, so the third edit drops the first.
    const big = 'x'.repeat(1_010);
    for (const [i, name] of ['big1.txt', 'big2.txt', 'big3.txt'].entries()) {
      writeFileSync(join(root, name), `${big}${i}\n`);
      await editFileTool.execute(
        { path: name, old_string: `${i}\n`, new_string: `${i}!\n` },
        local,
      );
    }
    // The two latest changes can still be undone; the first lost its original.
    await memoryJournal.undoLast();
    await memoryJournal.undoLast();
    await expect(memoryJournal.undoLast()).rejects.toMatchObject({
      code: ErrorCode.UndoRefused,
      message: '백업을 찾을 수 없습니다.',
    });
  });
});
