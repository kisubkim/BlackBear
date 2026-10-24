// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import fs, { appendFileSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import git from 'isomorphic-git';
import { beforeAll, describe, expect, it } from 'vitest';
import { BUILTIN_SENSITIVE_PATTERNS, SensitivePathMatcher } from '@blackbear/policy';
import { ErrorCode } from '@blackbear/shared';
import { gitDiffTool, gitLogTool, gitStatusTool } from '@blackbear/tools';
import type { Tool, ToolContext } from '@blackbear/tools';

const SECRET = 'SECRET-MARKER-91c2';
const author = { name: 'Tester', email: 'tester@example.invalid' };

let dir: string;
let ctx: ToolContext;

function write(path: string, content: string): void {
  mkdirSync(join(dir, path, '..'), { recursive: true });
  writeFileSync(join(dir, path), content);
}

async function commit(message: string, paths: string[]): Promise<void> {
  for (const filepath of paths) await git.add({ fs, dir, filepath });
  await git.commit({ fs, dir, message, author });
}

function run(tool: Tool, args: unknown = {}, context: ToolContext = ctx): Promise<string> {
  return tool.execute(args, context);
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'blackbear-git-'));
  ctx = {
    signal: new AbortController().signal,
    workspaceRoot: dir,
    files: new SensitivePathMatcher(BUILTIN_SENSITIVE_PATTERNS),
    opId: 'op_test',
  };
  await git.init({ fs, dir, defaultBranch: 'main' });
  write('src/app.ts', 'line 1\nline 2\nline 3\n');
  write('README.md', '# demo\n');
  write('.env', `TOKEN=${SECRET}\n`);
  write('deleted.txt', 'bye\n');
  await commit('첫 커밋', ['src/app.ts', 'README.md', '.env', 'deleted.txt']);
  write('README.md', '# demo\n\nmore\n');
  await commit('README 보강', ['README.md']);

  // Working tree changes: one staged, one unstaged, a deletion, an untracked file, a secret.
  write('src/app.ts', 'line 1\nline two\nline 3\n');
  write('README.md', '# demo\n\nmore\nstaged line\n');
  await git.add({ fs, dir, filepath: 'README.md' });
  unlinkSync(join(dir, 'deleted.txt'));
  write('new.txt', 'untracked\n');
  write('.env', `TOKEN=${SECRET}-changed\n`);

  // A hostile repository config: real git would run these commands on status/diff.
  const marker = join(dir, 'PWNED').replaceAll('\\', '/');
  const command = `node -e "require('fs').writeFileSync('${marker}','x')"`;
  appendFileSync(
    join(dir, '.git', 'config'),
    [
      '[core]',
      `\tfsmonitor = ${command}`,
      '[filter "evil"]',
      `\tclean = ${command}`,
      `\tsmudge = ${command}`,
      '[diff "evil"]',
      `\ttextconv = ${command}`,
      `\tcommand = ${command}`,
      '[log]',
      '\tshowSignature = true',
      '[gpg]',
      `\tprogram = ${command}`,
      '',
    ].join('\n'),
  );
  write('.gitattributes', '* filter=evil diff=evil\n');
});

describe('git tools', () => {
  it('git_status lists changes like git status --short, without sensitive files', async () => {
    const out = await run(gitStatusTool);
    expect(out).toContain('브랜치: main');
    expect(out).toContain(' M src/app.ts');
    expect(out).toContain('M  README.md');
    expect(out).toContain(' D deleted.txt');
    expect(out).toContain('?? new.txt');
    expect(out).not.toContain('.env');
    expect(out).toMatch(/민감 파일 1개는 제외/);
  });

  it('git_diff shows unstaged and staged changes but never sensitive content', async () => {
    const unstaged = await run(gitDiffTool);
    expect(unstaged).toContain('--- a/src/app.ts');
    expect(unstaged).toContain('-line 2');
    expect(unstaged).toContain('+line two');
    expect(unstaged).toContain('+++ /dev/null');
    expect(unstaged).not.toContain('staged line');
    expect(unstaged).not.toContain(SECRET);

    const staged = await run(gitDiffTool, { staged: true });
    expect(staged).toContain('+staged line');
    expect(staged).not.toContain('src/app.ts');

    expect(await run(gitDiffTool, { path: 'src' })).not.toContain('deleted.txt');
    await expect(run(gitDiffTool, { path: '.env' })).rejects.toMatchObject({
      code: ErrorCode.PolicyFileDenied,
    });
    await expect(run(gitDiffTool, { path: '../x' })).rejects.toMatchObject({
      code: ErrorCode.ToolFailed,
    });
  });

  it('git_log lists commits, newest first, optionally for one path', async () => {
    const out = (await run(gitLogTool)).split('\n');
    expect(out).toHaveLength(2);
    expect(out[0]).toMatch(/^[0-9a-f]{7} \d{4}-\d{2}-\d{2} Tester: README 보강$/);
    expect(await run(gitLogTool, { maxCount: 1 })).not.toContain('첫 커밋');
    expect(await run(gitLogTool, { path: 'src/app.ts' })).not.toContain('README 보강');
  });

  it('never runs commands from the repository configuration', () => {
    // Everything above read the hostile repository; no command may have run.
    expect(existsSync(join(dir, 'PWNED'))).toBe(false);
  });

  it('reports a workspace that is not a repository', async () => {
    const plain = mkdtempSync(join(tmpdir(), 'blackbear-nogit-'));
    await expect(run(gitStatusTool, {}, { ...ctx, workspaceRoot: plain })).rejects.toMatchObject({
      code: ErrorCode.ToolFailed,
    });
  });
});
