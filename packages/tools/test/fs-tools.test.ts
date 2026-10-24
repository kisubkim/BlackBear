// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { BUILTIN_SENSITIVE_PATTERNS, SensitivePathMatcher } from '@blackbear/policy';
import { ErrorCode } from '@blackbear/shared';
import { globFilesTool, listDirTool, readFileTool, searchTextTool } from '@blackbear/tools';
import type { Tool, ToolContext } from '@blackbear/tools';

const SECRET = 'SECRET-MARKER-7f3a';

let root: string;
let ctx: ToolContext;

function write(path: string, content: string | Buffer): void {
  mkdirSync(join(root, path, '..'), { recursive: true });
  writeFileSync(join(root, path), content);
}

/** Creates a link, or returns false where the OS does not allow it (Windows without Developer Mode). */
function tryLink(target: string, path: string, type: 'file' | 'junction'): boolean {
  try {
    symlinkSync(join(root, target), join(root, path), type);
    return true;
  } catch {
    return false;
  }
}

async function run(tool: Tool, args: unknown): Promise<string> {
  return tool.execute(args, ctx);
}

async function errorCode(tool: Tool, args: unknown): Promise<string> {
  try {
    await run(tool, args);
    return 'no error';
  } catch (err) {
    return (err as { code?: string }).code ?? 'unknown';
  }
}

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'blackbear-fs-'));
  ctx = {
    signal: new AbortController().signal,
    workspaceRoot: root,
    files: new SensitivePathMatcher([...BUILTIN_SENSITIVE_PATTERNS, 'private/**']),
    opId: 'op_test',
  };
  write('.env', `TOKEN=${SECRET}`);
  write('.env.local', `TOKEN=${SECRET}`);
  write('config/server.pem', SECRET);
  write('.ssh/id_rsa', SECRET);
  write('private/notes.md', `${SECRET} in private`);
  write('src/app.ts', 'export const answer = 42;\nconsole.log("hello world");\n');
  write('src/util.ts', 'export function hello() {\n  return "Hello";\n}\n');
  write('build/out.js', 'hello from build');
  write('.gitignore', 'build/\n');
  write('image.bin', Buffer.from([0x68, 0x65, 0x00, 0x6c, 0x6f]));
});

describe('read_file', () => {
  it('reads files and line ranges inside the workspace', async () => {
    expect(await run(readFileTool, { path: 'src/app.ts' })).toContain('answer = 42');
    expect(await run(readFileTool, { path: 'src/util.ts', startLine: 2, endLine: 2 })).toBe(
      '  return "Hello";',
    );
  });

  it('refuses sensitive files however the path is written', async () => {
    for (const path of [
      '.env',
      '.ENV',
      './.env.local',
      'src/../.env',
      'config\\server.pem',
      'CONFIG/SERVER.PEM',
      '.ssh/id_rsa',
      'private/notes.md',
      join(root, '.env'),
    ]) {
      expect(await errorCode(readFileTool, { path }), path).toBe(ErrorCode.PolicyFileDenied);
    }
  });

  it('refuses paths outside the workspace and binary files', async () => {
    expect(await errorCode(readFileTool, { path: '../outside.txt' })).toBe(ErrorCode.ToolFailed);
    expect(await errorCode(readFileTool, { path: 'image.bin' })).toBe(ErrorCode.ToolFailed);
    expect(await errorCode(readFileTool, {})).toBe(ErrorCode.ToolArgsInvalid);
  });

  it('checks the real path of a symlinked file', async ({ skip }) => {
    if (!tryLink('.env', 'innocent.txt', 'file')) skip();
    expect(await errorCode(readFileTool, { path: 'innocent.txt' })).toBe(
      ErrorCode.PolicyFileDenied,
    );
  });

  it('checks the real path through a directory junction or link', async () => {
    // Junctions need no special rights on Windows; elsewhere this is a directory symlink.
    expect(tryLink('.ssh', 'keys', 'junction')).toBe(true);
    expect(await errorCode(readFileTool, { path: 'keys/id_rsa' })).toBe(ErrorCode.PolicyFileDenied);
  });

  it.runIf(process.platform === 'win32')(
    'refuses alternate data streams and 8.3 short names of sensitive files',
    async () => {
      expect(await errorCode(readFileTool, { path: 'src/app.ts:hidden' })).toBe(
        ErrorCode.ToolArgsInvalid,
      );
      // The short name ("ENV~1.PRO") matches no pattern itself; only the real path does.
      write('.env.production', SECRET);
      const listing = execFileSync('cmd.exe', ['/d', '/c', 'dir', '/a', '/x', root], {
        encoding: 'utf8',
      });
      const short = /\s([A-Z0-9_-]{1,8}~\d(?:\.[A-Z0-9]{1,3})?)\s+\.env\.production/i.exec(
        listing,
      )?.[1];
      // Short names exist only where the volume generates them (fsutil 8dot3name).
      if (short && existsSync(join(root, short))) {
        expect(await errorCode(readFileTool, { path: short })).toBe(ErrorCode.PolicyFileDenied);
        expect(await errorCode(readFileTool, { path: short.toLowerCase() })).toBe(
          ErrorCode.PolicyFileDenied,
        );
      }
    },
  );
});

describe('listing and search', () => {
  it('list_dir leaves sensitive entries out and says how many', async () => {
    const out = await run(listDirTool, {});
    expect(out).toContain('src/');
    expect(out).not.toMatch(/\.env|\.ssh|private/);
    expect(out).toMatch(/민감 파일 \d+개는 제외/);
    expect(await errorCode(listDirTool, { path: '.ssh' })).toBe(ErrorCode.PolicyFileDenied);
  });

  it('glob_files matches patterns but never returns sensitive or ignored files', async () => {
    const ts = await run(globFilesTool, { pattern: 'src/**/*.ts' });
    expect(ts.split('\n').slice(0, 2)).toEqual(['src/app.ts', 'src/util.ts']);
    const all = await run(globFilesTool, { pattern: '**/*' });
    expect(all).not.toMatch(/\.env|server\.pem|id_rsa|private|build\/out\.js/);
    expect(await errorCode(globFilesTool, { pattern: 'x'.repeat(201) })).toBe(
      ErrorCode.ToolArgsInvalid,
    );
  });

  it('search_text finds text case-insensitively and skips sensitive, ignored and binary files', async () => {
    const out = await run(searchTextTool, { query: 'hello' });
    expect(out).toContain('src/app.ts:2: console.log("hello world");');
    expect(out).toContain('src/util.ts:2: return "Hello";');
    expect(out).not.toContain('build/');
    expect(await run(searchTextTool, { query: SECRET })).toMatch(/^\(일치하는 내용 없음\)/);
    expect(await run(searchTextTool, { query: 'Hello', caseSensitive: true })).not.toContain(
      'app.ts',
    );
    expect(await run(searchTextTool, { query: 'hello', glob: '**/util.ts' })).not.toContain(
      'app.ts',
    );
  });
});
