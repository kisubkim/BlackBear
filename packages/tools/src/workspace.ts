// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { lstat, readFile, readdir, realpath } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import ignorePackage from 'ignore';
import type { Ignore } from 'ignore';
import { BlackbearError, ErrorCode } from '@blackbear/shared';
import { SensitivePathMatcher } from '@blackbear/policy';

/**
 * Path handling shared by the file tools. Every path a tool touches is
 * resolved here, so the workspace boundary and the sensitive-file list are
 * checked in one place.
 */

export class SensitiveFileError extends BlackbearError {
  constructor(readonly pattern: string) {
    super(ErrorCode.PolicyFileDenied, '민감 파일로 지정된 경로라 접근할 수 없습니다.', {
      details: { pattern },
    });
  }
}

function outside(rel: string): boolean {
  return rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel);
}

export interface ResolvedPath {
  /** Real absolute path (symlinks resolved). */
  absolute: string;
  /** Path relative to the real workspace root, with "/" separators ("" for the root). */
  relative: string;
}

function slash(path: string): string {
  return path.split(sep).join('/');
}

/**
 * Resolves `input` inside the workspace. The sensitive-file list is checked
 * against both the path as written and the real path after resolving
 * symlinks, so neither a link named "notes.txt" pointing at ".env" nor a link
 * inside a blocked directory gets through. Alternate data streams
 * ("file:stream") are refused on Windows.
 */
export async function resolveInWorkspace(
  workspaceRoot: string,
  input: string,
  files: SensitivePathMatcher,
): Promise<ResolvedPath> {
  if (input.includes('\0')) throw argsError('경로에 사용할 수 없는 문자가 있습니다.');
  const root = await realpath(workspaceRoot);
  const lexical = resolve(workspaceRoot, input);
  const lexicalRel = relative(resolve(workspaceRoot), lexical);
  if (process.platform === 'win32' && lexical.slice(2).includes(':')) {
    throw argsError('경로에 사용할 수 없는 문자가 있습니다.');
  }
  if (outside(lexicalRel)) {
    throw new BlackbearError(ErrorCode.ToolFailed, '작업 디렉터리 밖의 경로는 사용할 수 없습니다.');
  }
  const asWritten = files.match(slash(lexicalRel));
  if (asWritten) throw new SensitiveFileError(asWritten);

  let real: string;
  try {
    real = await realpath(lexical);
  } catch {
    throw new BlackbearError(ErrorCode.ToolFailed, '파일이나 디렉터리를 찾을 수 없습니다.');
  }
  const rel = relative(root, real);
  if (outside(rel)) {
    throw new BlackbearError(ErrorCode.ToolFailed, '작업 디렉터리 밖의 경로는 사용할 수 없습니다.');
  }
  const target = files.match(slash(rel));
  if (target) throw new SensitiveFileError(target);
  return { absolute: real, relative: slash(rel) };
}

/**
 * Paths no tool may write, on top of the sensitive-file list (a built-in lock:
 * no policy can lift it). Matched like sensitive patterns: any depth, any case.
 */
export const WRITE_LOCKED_PATTERNS: readonly string[] = ['.git/**', 'node_modules/**'];
const writeLocked = new SensitivePathMatcher(WRITE_LOCKED_PATTERNS);

export interface WriteTarget extends ResolvedPath {
  /** False when the file does not exist yet (its parent folders may not either). */
  exists: boolean;
}

function lockedError(): BlackbearError {
  return new BlackbearError(
    ErrorCode.ToolFailed,
    '이 경로에는 쓸 수 없습니다(.git, node_modules 아래는 보호됨).',
  );
}

function checkWritable(rel: string, files: SensitivePathMatcher): void {
  const sensitive = files.match(rel);
  if (sensitive) throw new SensitiveFileError(sensitive);
  if (writeLocked.match(rel)) throw lockedError();
}

/**
 * Resolves a file to write inside the workspace. Same checks as reading
 * (workspace boundary, sensitive files on the path as written and the real
 * path) plus the write locks. Writing through a symbolic link is refused;
 * for a new file, the nearest existing parent folder must resolve inside the
 * workspace.
 */
export async function resolveForWrite(
  workspaceRoot: string,
  input: string,
  files: SensitivePathMatcher,
): Promise<WriteTarget> {
  if (input.includes('\0') || input.trim() === '') {
    throw argsError('경로에 사용할 수 없는 문자가 있습니다.');
  }
  const root = await realpath(workspaceRoot);
  const lexical = resolve(workspaceRoot, input);
  const lexicalRel = relative(resolve(workspaceRoot), lexical);
  if (process.platform === 'win32' && lexical.slice(2).includes(':')) {
    throw argsError('경로에 사용할 수 없는 문자가 있습니다.');
  }
  if (outside(lexicalRel) || lexicalRel === '') {
    throw new BlackbearError(ErrorCode.ToolFailed, '작업 디렉터리 밖의 경로는 사용할 수 없습니다.');
  }
  checkWritable(slash(lexicalRel), files);

  const info = await lstat(lexical).catch(() => null);
  if (info?.isSymbolicLink()) {
    throw new BlackbearError(ErrorCode.ToolFailed, '심볼릭 링크에는 쓸 수 없습니다.');
  }
  if (info && !info.isFile()) {
    throw new BlackbearError(ErrorCode.ToolFailed, '일반 파일이 아닙니다.');
  }

  // Resolve the deepest folder that exists; whatever is missing below it is created later.
  let existing = info ? lexical : dirname(lexical);
  const missing: string[] = info ? [] : [basename(lexical)];
  for (;;) {
    const found = await realpath(existing).catch(() => null);
    if (found !== null) {
      existing = found;
      break;
    }
    const parent = dirname(existing);
    if (parent === existing) {
      throw new BlackbearError(
        ErrorCode.ToolFailed,
        '작업 디렉터리 밖의 경로는 사용할 수 없습니다.',
      );
    }
    missing.unshift(basename(existing));
    existing = parent;
  }
  const absolute = join(existing, ...missing);
  const rel = relative(root, absolute);
  if (outside(rel) || rel === '') {
    throw new BlackbearError(ErrorCode.ToolFailed, '작업 디렉터리 밖의 경로는 사용할 수 없습니다.');
  }
  checkWritable(slash(rel), files);
  return { absolute, relative: slash(rel), exists: info !== null };
}

export function argsError(message: string): BlackbearError {
  return new BlackbearError(ErrorCode.ToolArgsInvalid, message);
}

// "ignore" is CommonJS with an ES-style default export in its typings; under NodeNext
// the default import is the module object, whose `default` is the factory.
const createIgnore = ignorePackage.default;

/** Directories never descended into by listings and searches. */
const SKIPPED_DIRS = new Set(['.git', 'node_modules']);

export interface WalkEntry {
  /** Workspace-relative path with "/" separators. */
  path: string;
  absolute: string;
  kind: 'file' | 'dir';
}

export interface WalkResult {
  entries: WalkEntry[];
  /** Sensitive entries left out. */
  hidden: number;
  /** True when a limit stopped the walk early. */
  truncated: boolean;
}

export interface WalkOptions {
  /** Workspace-relative directory to start from ("" = root). */
  start: string;
  files: SensitivePathMatcher;
  maxEntries: number;
  signal: AbortSignal;
  /** Respect the workspace root's .gitignore (default true). */
  gitignore?: boolean;
}

async function rootIgnore(root: string): Promise<Ignore | null> {
  try {
    return createIgnore().add(await readFile(join(root, '.gitignore'), 'utf8'));
  } catch {
    return null;
  }
}

/**
 * Breadth-first walk below `start`. Symbolic links are not followed (they
 * could leave the workspace or loop), sensitive paths are skipped and
 * counted, and `.git`/`node_modules` are never entered.
 */
export async function walk(root: string, options: WalkOptions): Promise<WalkResult> {
  const realRoot = await realpath(root);
  const ig = options.gitignore === false ? null : await rootIgnore(realRoot);
  const entries: WalkEntry[] = [];
  let hidden = 0;
  const queue = [options.start];
  while (queue.length > 0) {
    if (options.signal.aborted) break;
    const dir = queue.shift() as string;
    let items;
    try {
      items = await readdir(join(realRoot, dir), { withFileTypes: true });
    } catch {
      continue;
    }
    items.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const item of items) {
      const path = dir === '' ? item.name : `${dir}/${item.name}`;
      const isDir = item.isDirectory();
      if (!isDir && !item.isFile()) continue; // symlinks, sockets, devices
      if (isDir && SKIPPED_DIRS.has(item.name)) continue;
      if (options.files.match(path)) {
        hidden++;
        continue;
      }
      if (ig?.ignores(isDir ? `${path}/` : path)) continue;
      if (entries.length >= options.maxEntries) return { entries, hidden, truncated: true };
      entries.push({ path, absolute: join(realRoot, path), kind: isDir ? 'dir' : 'file' });
      if (isDir) queue.push(path);
    }
  }
  return { entries, hidden, truncated: false };
}

/** True when the buffer looks like binary data (a NUL byte in the first 8 KB). */
export function isBinary(buffer: Buffer): boolean {
  return buffer.subarray(0, 8192).includes(0);
}
