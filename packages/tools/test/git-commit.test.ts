// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import fs, { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import git from 'isomorphic-git';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BUILTIN_SENSITIVE_PATTERNS, SensitivePathMatcher } from '@blackbear/policy';
import { ErrorCode } from '@blackbear/shared';
import { gitCommitTool, userFromGitConfig } from '@blackbear/tools';
import type { PreparedCall, ToolContext } from '@blackbear/tools';

let dir: string;
let ctx: ToolContext;
const savedHome = { HOME: process.env['HOME'], USERPROFILE: process.env['USERPROFILE'] };

/**
 * isomorphic-git compares file times in whole seconds, like the index, so an
 * edit in the same second as the last `add` can look unchanged ("racy clean").
 * Every write here gets a later time, as edits made by a person would.
 */
let clock = Math.floor(Date.now() / 1000);
function write(path: string, content: string): void {
  mkdirSync(join(dir, path, '..'), { recursive: true });
  writeFileSync(join(dir, path), content);
  clock += 2;
  utimesSync(join(dir, path), clock, clock);
}

async function prepare(args: unknown): Promise<PreparedCall> {
  const prepared = await gitCommitTool.prepare?.(args, ctx);
  if (!prepared) throw new Error('no prepare');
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

const status = async (filepath: string) => git.status({ fs, dir, filepath });

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'blackbear-commit-'));
  // Global git config is read from the home folder: point it at an empty one.
  const home = mkdtempSync(join(tmpdir(), 'blackbear-home-'));
  process.env['HOME'] = home;
  process.env['USERPROFILE'] = home;
  ctx = {
    signal: new AbortController().signal,
    workspaceRoot: dir,
    files: new SensitivePathMatcher(BUILTIN_SENSITIVE_PATTERNS),
    opId: 'op_test',
  };
  await git.init({ fs, dir, defaultBranch: 'main' });
  await git.setConfig({ fs, dir, path: 'user.name', value: '테스터' });
  await git.setConfig({ fs, dir, path: 'user.email', value: 'tester@example.com' });
  write('README.md', '# 시작\n');
  write('src/a.ts', 'export const a = 1;\n');
  write('src/b.ts', 'export const b = 1;\n');
  for (const filepath of ['README.md', 'src/a.ts', 'src/b.ts'])
    await git.add({ fs, dir, filepath });
  await git.commit({ fs, dir, message: 'init', author: { name: 'x', email: 'x@example.com' } });
});

afterEach(() => {
  if (savedHome.HOME === undefined) delete process.env['HOME'];
  else process.env['HOME'] = savedHome.HOME;
  if (savedHome.USERPROFILE === undefined) delete process.env['USERPROFILE'];
  else process.env['USERPROFILE'] = savedHome.USERPROFILE;
});

describe('git_commit', () => {
  it('shows the message, files and author, then commits only the named files', async () => {
    write('src/a.ts', 'export const a = 2;\n');
    write('src/b.ts', 'export const b = 2;\n');
    write('src/new.ts', 'export const n = 1;\n');
    const prepared = await prepare({
      message: '기능 추가\n\n자세한 설명',
      paths: ['src/a.ts', 'src/new.ts'],
    });
    expect(prepared.details?.title).toBe('Git 커밋 승인: 기능 추가');
    expect(prepared.details?.lines).toEqual(
      expect.arrayContaining([
        '  기능 추가',
        '  M src/a.ts',
        '  A src/new.ts',
        '작성자: 테스터 <tester@example.com>',
        'Git 훅(pre-commit 등)은 실행되지 않고, push는 하지 않습니다.',
      ]),
    );
    // Nothing is staged or committed until run.
    expect(await status('src/a.ts')).toBe('*modified');
    const text = await prepared.run();
    expect(text).toMatch(/^커밋했습니다: [0-9a-f]{7} \(파일 2개, 브랜치 main\)/);
    expect(prepared.outcome).toMatchObject({ fileCount: 2 });
    const [head] = await git.log({ fs, dir, depth: 1 });
    expect(head?.commit.message).toBe('기능 추가\n\n자세한 설명\n');
    expect(head?.commit.author).toMatchObject({ name: '테스터', email: 'tester@example.com' });
    expect(await status('src/a.ts')).toBe('unmodified');
    expect(await status('src/new.ts')).toBe('unmodified');
    expect(await status('src/b.ts')).toBe('*modified'); // not named, left alone
  });

  it('commits a deletion and everything under a folder', async () => {
    rmSync(join(dir, 'src/b.ts'));
    write('src/a.ts', 'export const a = 3;\n');
    await (await prepare({ message: '정리', paths: ['src'] })).run();
    expect(await status('src/b.ts')).toBe('absent');
    expect(await status('src/a.ts')).toBe('unmodified');
  });

  it('refuses when other files are already staged (they would be in the commit)', async () => {
    write('README.md', '# 바뀜\n');
    await git.add({ fs, dir, filepath: 'README.md' });
    write('src/a.ts', 'export const a = 4;\n');
    const result = await failure(prepare({ message: 'x', paths: ['src/a.ts'] }));
    expect(result.message).toContain('이미 스테이징되어');
  });

  it('refuses a named sensitive file and leaves sensitive files out of a folder', async () => {
    write('.env', 'TOKEN=x\n');
    expect((await failure(prepare({ message: 'x', paths: ['.env'] }))).code).toBe(
      ErrorCode.PolicyFileDenied,
    );
    write('config/.env.local', 'TOKEN=y\n');
    write('config/app.json', '{}\n');
    const prepared = await prepare({ message: 'config', paths: ['config'] });
    expect(prepared.details?.lines.join('\n')).not.toContain('.env');
    await prepared.run();
    expect(await status('config/.env.local')).toBe('*added');
  });

  it('never commits the work records in .blackbear/ (ADR 0008)', async () => {
    write('.blackbear/STATUS.md', '# 작업 상태\n');
    expect(
      (await failure(prepare({ message: 'x', paths: ['.blackbear/STATUS.md'] }))).message,
    ).toContain('.blackbear/');
    write('src/a.ts', 'export const a = 5;\n');
    const prepared = await prepare({ message: '전체', paths: ['.'] });
    expect(prepared.details?.lines.join('\n')).not.toContain('.blackbear');
    await prepared.run();
    expect(await status('.blackbear/STATUS.md')).toBe('*added');
  });

  it('does not commit when a file changes after the question was shown', async () => {
    write('src/a.ts', 'export const a = 5;\n');
    const prepared = await prepare({ message: 'x', paths: ['src/a.ts'] });
    write('src/a.ts', 'export const a = 6; // changed meanwhile\n');
    expect((await failure(prepared.run())).code).toBe(ErrorCode.FileConflict);
    const [head] = await git.log({ fs, dir, depth: 1 });
    expect(head?.commit.message).toBe('init\n');
  });

  it('refuses paths without changes, empty messages and paths outside the workspace', async () => {
    expect((await failure(prepare({ message: 'x', paths: ['src/a.ts'] }))).message).toContain(
      '변경이 없는 경로',
    );
    expect((await failure(prepare({ message: '  ', paths: ['src'] }))).code).toBe(
      ErrorCode.ToolArgsInvalid,
    );
    expect((await failure(prepare({ message: 'x', paths: ['../x'] }))).code).toBe(
      ErrorCode.ToolFailed,
    );
  });

  it('needs an author', async () => {
    await git.setConfig({ fs, dir, path: 'user.email', value: undefined });
    write('src/a.ts', 'export const a = 7;\n');
    expect((await failure(prepare({ message: 'x', paths: ['src/a.ts'] }))).message).toContain(
      'user.email',
    );
  });

  it('reads the author from the global config like git', async () => {
    await git.setConfig({ fs, dir, path: 'user.name', value: undefined });
    await git.setConfig({ fs, dir, path: 'user.email', value: undefined });
    writeFileSync(
      join(process.env['HOME'] ?? '', '.gitconfig'),
      '[core]\n\tautocrlf = true\n[user]\n\tname = "전역 사용자"\n\temail = global@example.com\n',
    );
    write('src/a.ts', 'export const a = 8;\n');
    const prepared = await prepare({ message: 'x', paths: ['src/a.ts'] });
    expect(prepared.details?.lines).toContain('작성자: 전역 사용자 <global@example.com>');
  });
});

describe('userFromGitConfig', () => {
  it('reads only the [user] section', () => {
    expect(
      userFromGitConfig('[remote "o"]\n name = no\n[user]\n  name = 김\n  email = a@b.c\n# c\n'),
    ).toEqual({ name: '김', email: 'a@b.c' });
  });
});
