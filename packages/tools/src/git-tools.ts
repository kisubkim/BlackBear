// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import fs from 'node:fs';
import { lstat, readFile, readlink, realpath } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import git from 'isomorphic-git';
import { createTwoFilesPatch } from 'diff';
import { BlackbearError, ErrorCode } from '@blackbear/shared';
import type { SensitivePathMatcher } from '@blackbear/policy';
import type { Tool, ToolContext } from './tools.js';
import { SensitiveFileError, argsError, isBinary } from './workspace.js';

/**
 * Read-only Git tools. They read the repository with isomorphic-git (pure
 * JavaScript) instead of running the git executable, so no child process is
 * started and repository configuration cannot make them run commands
 * (fsmonitor, filters, textconv, pagers, signature checks). Network
 * operations are never called.
 */

const DIFF_MAX_BYTES = 64 * 1024;
const LOG_DEFAULT = 20;
const LOG_MAX = 100;
const STATUS_MAX = 300;

export interface Repo {
  /** Real path of the repository's working tree. */
  dir: string;
  /** Workspace position inside the repository ("" when it is the repository root). */
  prefix: string;
  workspace: string;
  cache: object;
}

type Args = Record<string, unknown>;

function asArgs(args: unknown): Args {
  return typeof args === 'object' && args !== null ? (args as Args) : {};
}

function slash(path: string): string {
  return path.split(sep).join('/');
}

/**
 * The working tree containing `start`: the nearest directory upwards with a
 * `.git` directory, like git itself. (isomorphic-git's findRoot is not used:
 * with Windows paths it ends up checking the process's current directory.)
 * A `.git` file (linked worktree, submodule) is not supported.
 */
async function findRepoRoot(start: string): Promise<string> {
  let current = start;
  for (;;) {
    const info = await lstat(join(current, '.git')).catch(() => null);
    if (info?.isDirectory()) return current;
    if (info) {
      throw new BlackbearError(
        ErrorCode.ToolFailed,
        'Git worktree·submodule 형태의 저장소는 아직 지원하지 않습니다.',
      );
    }
    const parent = dirname(current);
    if (parent === current) {
      throw new BlackbearError(ErrorCode.ToolFailed, '작업 디렉터리가 Git 저장소가 아닙니다.');
    }
    current = parent;
  }
}

export async function openRepo(ctx: ToolContext): Promise<Repo> {
  const workspace = await realpath(ctx.workspaceRoot);
  const dir = await findRepoRoot(workspace);
  return { dir, prefix: slash(relative(dir, workspace)), workspace, cache: {} };
}

/** Repository path → workspace-relative path, or null when outside the workspace. */
export function toWorkspace(repo: Repo, filepath: string): string | null {
  if (repo.prefix === '') return filepath;
  return filepath.startsWith(`${repo.prefix}/`) ? filepath.slice(repo.prefix.length + 1) : null;
}

function toRepo(repo: Repo, workspacePath: string): string {
  if (repo.prefix === '') return workspacePath;
  return workspacePath === '' ? repo.prefix : `${repo.prefix}/${workspacePath}`;
}

/**
 * Optional path filter given by the model, checked lexically (the file may be
 * deleted) against the workspace boundary and the sensitive-file list.
 */
export function pathFilter(ctx: ToolContext, value: unknown): string {
  if (value === undefined || value === null || value === '' || value === '.') return '';
  if (typeof value !== 'string' || value.includes('\0')) {
    throw argsError('path 인자는 문자열이어야 합니다.');
  }
  const rel = relative(resolve(ctx.workspaceRoot), resolve(ctx.workspaceRoot, value));
  if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new BlackbearError(ErrorCode.ToolFailed, '작업 디렉터리 밖의 경로는 사용할 수 없습니다.');
  }
  const path = slash(rel);
  const pattern = ctx.files.match(path);
  if (pattern) throw new SensitiveFileError(pattern);
  return path;
}

export function within(path: string, filter: string): boolean {
  return filter === '' || path === filter || path.startsWith(`${filter}/`);
}

/** Status rows ([path, head, workdir, stage]) inside the workspace, sensitive files left out. */
async function changedFiles(
  repo: Repo,
  files: SensitivePathMatcher,
  filter: string,
): Promise<{ rows: [string, number, number, number][]; hidden: number }> {
  const scope = toRepo(repo, filter);
  const matrix = await git.statusMatrix({
    fs,
    dir: repo.dir,
    cache: repo.cache,
    ...(scope === '' ? {} : { filepaths: [scope] }),
  });
  const rows: [string, number, number, number][] = [];
  let hidden = 0;
  for (const [filepath, head, workdir, stage] of matrix) {
    if (head === 1 && workdir === 1 && stage === 1) continue;
    const path = toWorkspace(repo, filepath);
    if (path === null || !within(path, filter)) continue;
    if (files.match(path)) {
      hidden++;
      continue;
    }
    rows.push([path, head, workdir, stage]);
  }
  return { rows, hidden };
}

function statusCode(head: number, workdir: number, stage: number): string {
  if (head === 0 && stage === 0) return '??';
  const x = stage === 0 ? (head === 1 ? 'D' : ' ') : head === 0 ? 'A' : stage === 1 ? ' ' : 'M';
  const y = workdir === 0 ? 'D' : stage === 2 || (stage === 1 && workdir === 1) ? ' ' : 'M';
  return `${x}${y}`;
}

function hiddenNote(hidden: number): string {
  return hidden > 0 ? `\n(민감 파일 ${hidden}개는 제외했습니다)` : '';
}

export const gitStatusTool: Tool = {
  spec: {
    name: 'git_status',
    description:
      '현재 브랜치와 변경된 파일 목록을 git status --short 형식(XY 경로)으로 보여 줍니다. 읽기 전용.',
    parameters: {
      type: 'object',
      properties: { path: { type: 'string', description: '이 경로 아래만 보기(선택)' } },
      additionalProperties: false,
    },
  },
  trust: 'builtin',
  category: 'read',
  capabilities: ['git.read'],
  async execute(raw, ctx) {
    const filter = pathFilter(ctx, asArgs(raw)['path']);
    const repo = await openRepo(ctx);
    const branch = await git
      .currentBranch({ fs, dir: repo.dir })
      .catch(() => undefined)
      .then((b) => b ?? '(분리된 HEAD)');
    const { rows, hidden } = await changedFiles(repo, ctx.files, filter);
    const lines = rows.slice(0, STATUS_MAX).map(([p, h, w, s]) => `${statusCode(h, w, s)} ${p}`);
    if (rows.length > STATUS_MAX) lines.push(`…(${rows.length - STATUS_MAX}개 더 있음)`);
    const body = lines.length === 0 ? '(변경 없음)' : lines.join('\n');
    return `브랜치: ${branch}\n${body}${hiddenNote(hidden)}`;
  },
};

/** Blob content at HEAD and in the index for the given repository paths. */
async function headAndStage(
  repo: Repo,
  paths: Set<string>,
): Promise<Map<string, { head?: string; stage?: string }>> {
  const oids = new Map<string, { head?: string; stage?: string }>();
  const headRef = await git.resolveRef({ fs, dir: repo.dir, ref: 'HEAD' }).catch(() => null);
  const trees = headRef ? [git.TREE({ ref: 'HEAD' }), git.STAGE()] : [git.STAGE()];
  await git.walk({
    fs,
    dir: repo.dir,
    cache: repo.cache,
    trees,
    map: async (filepath, entries) => {
      if (!paths.has(filepath)) return undefined;
      const [head, stage] = headRef ? entries : [null, entries[0]];
      const entry: { head?: string; stage?: string } = {};
      if (head && (await head.type()) === 'blob') entry.head = await head.oid();
      if (stage && (await stage.type()) === 'blob') entry.stage = await stage.oid();
      oids.set(filepath, entry);
      return undefined;
    },
  });
  return oids;
}

async function blobText(repo: Repo, oid: string | undefined): Promise<Buffer | null> {
  if (!oid) return null;
  const { blob } = await git.readBlob({ fs, dir: repo.dir, oid, cache: repo.cache });
  return Buffer.from(blob);
}

/** Working tree content as Git sees it: a symlink is its target path, never the linked file. */
async function workdirText(repo: Repo, filepath: string): Promise<Buffer | null> {
  const absolute = join(repo.dir, filepath);
  const info = await lstat(absolute).catch(() => null);
  if (!info) return null;
  if (info.isSymbolicLink()) return Buffer.from(await readlink(absolute));
  if (!info.isFile()) return null;
  return readFile(absolute);
}

export const gitDiffTool: Tool = {
  spec: {
    name: 'git_diff',
    description:
      '변경 내용을 unified diff로 보여 줍니다. 기본은 아직 스테이징하지 않은 변경, staged=true면 스테이징된 변경. 새로 추가된(추적 안 되는) 파일은 포함하지 않습니다. 읽기 전용.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '이 경로 아래만 보기(선택)' },
        staged: { type: 'boolean', description: '스테이징된 변경 보기(기본: false)' },
      },
      additionalProperties: false,
    },
  },
  trust: 'builtin',
  category: 'read',
  capabilities: ['git.read'],
  summarize: (args) => {
    const a = asArgs(args);
    const path = typeof a['path'] === 'string' && a['path'] !== '' ? a['path'] : '.';
    return a['staged'] === true ? `${path} (staged)` : path;
  },
  async execute(raw, ctx) {
    const args = asArgs(raw);
    const filter = pathFilter(ctx, args['path']);
    const staged = args['staged'] === true;
    const repo = await openRepo(ctx);
    const { rows, hidden } = await changedFiles(repo, ctx.files, filter);
    // Untracked files (not in HEAD or the index) are not part of a diff, as with git diff.
    const tracked = rows.filter(([, head, , stage]) => head !== 0 || stage !== 0);
    const blobs = await headAndStage(repo, new Set(tracked.map(([p]) => toRepo(repo, p))));
    const parts: string[] = [];
    let size = 0;
    let omitted = 0;
    for (const [path] of tracked) {
      if (ctx.signal.aborted) break;
      const repoPath = toRepo(repo, path);
      const oids = blobs.get(repoPath) ?? {};
      const before = staged ? await blobText(repo, oids.head) : await blobText(repo, oids.stage);
      const after = staged ? await blobText(repo, oids.stage) : await workdirText(repo, repoPath);
      if (before?.equals(after ?? Buffer.alloc(0)) && after !== null) continue;
      if (before === null && after === null) continue;
      let part: string;
      if ((before && isBinary(before)) || (after && isBinary(after))) {
        part = `바이너리 파일 변경: ${path}`;
      } else {
        part = createTwoFilesPatch(
          before === null ? '/dev/null' : `a/${path}`,
          after === null ? '/dev/null' : `b/${path}`,
          before?.toString('utf8') ?? '',
          after?.toString('utf8') ?? '',
          '',
          '',
          { context: 3 },
        )
          .split('\n')
          .slice(1) // drop the "====" separator line
          .join('\n')
          .trimEnd();
      }
      if (size + part.length > DIFF_MAX_BYTES) {
        omitted++;
        continue;
      }
      size += part.length;
      parts.push(part);
    }
    let out = parts.length === 0 ? '(차이 없음)' : parts.join('\n');
    if (omitted > 0) out += `\n…(크기 제한으로 파일 ${omitted}개의 diff를 생략했습니다)`;
    return out + hiddenNote(hidden);
  },
};

export const gitLogTool: Tool = {
  spec: {
    name: 'git_log',
    description: `최근 커밋 목록(짧은 해시, 날짜, 작성자, 제목)을 보여 줍니다 (기본 ${LOG_DEFAULT}개, 최대 ${LOG_MAX}개). 읽기 전용.`,
    parameters: {
      type: 'object',
      properties: {
        maxCount: { type: 'integer', minimum: 1, maximum: LOG_MAX, description: '커밋 수' },
        path: { type: 'string', description: '이 경로를 바꾼 커밋만(선택)' },
      },
      additionalProperties: false,
    },
  },
  trust: 'builtin',
  category: 'read',
  capabilities: ['git.read'],
  async execute(raw, ctx) {
    const args = asArgs(raw);
    const count = args['maxCount'];
    if (
      count !== undefined &&
      (typeof count !== 'number' || !Number.isInteger(count) || count < 1)
    ) {
      throw argsError('maxCount 인자는 1 이상의 정수여야 합니다.');
    }
    const depth = Math.min(LOG_MAX, (count as number | undefined) ?? LOG_DEFAULT);
    const filter = pathFilter(ctx, args['path']);
    const repo = await openRepo(ctx);
    const scope = toRepo(repo, filter);
    let commits;
    try {
      commits = await git.log({
        fs,
        dir: repo.dir,
        depth,
        cache: repo.cache,
        ...(scope === '' ? {} : { filepath: scope }),
      });
    } catch {
      return '(커밋 없음)';
    }
    if (commits.length === 0) return '(커밋 없음)';
    return commits
      .map(({ oid, commit }) => {
        const date = new Date(commit.author.timestamp * 1000).toISOString().slice(0, 10);
        const subject = commit.message.split('\n')[0] ?? '';
        return `${oid.slice(0, 7)} ${date} ${commit.author.name}: ${subject}`;
      })
      .join('\n');
  },
};
