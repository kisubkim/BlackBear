// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import fs from 'node:fs';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import git from 'isomorphic-git';
import { BlackbearError, ErrorCode } from '@blackbear/shared';
import { sha256 } from './changes.js';
import { openRepo, pathFilter, toWorkspace, within } from './git-tools.js';
import type { Repo } from './git-tools.js';
import type { PreparedCall, Tool, ToolContext } from './tools.js';
import { inProjectDir } from './project-files.js';
import { SensitiveFileError, argsError } from './workspace.js';

/**
 * git_commit (ADR 0005 §6, Phase 4b): stages the named files and commits
 * them in the local repository with isomorphic-git. No process is started, so
 * Git hooks (pre-commit, commit-msg, ...) do not run, and nothing is pushed.
 *
 * What is approved is exactly what is committed:
 * - only changes under the named paths, sensitive files never;
 * - refused when the person already staged other files (they would be in the commit);
 * - refused when a named file changes between the question and the commit.
 */

const MESSAGE_MAX = 5000;
const PATHS_MAX = 100;

type Row = [filepath: string, head: number, workdir: number, stage: number];

interface Author {
  name: string;
  email: string;
}

/** `user.name`/`user.email` from a git config file's text ([user] section only). */
export function userFromGitConfig(text: string): Partial<Author> {
  const out: Partial<Author> = {};
  let section = '';
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === '' || line.startsWith('#') || line.startsWith(';')) continue;
    const header = /^\[\s*([^\]\s"]+)/.exec(line);
    if (header) {
      section = (header[1] ?? '').toLowerCase();
      continue;
    }
    if (section !== 'user') continue;
    const entry = /^(\w+)\s*=\s*(.*)$/.exec(line);
    if (!entry) continue;
    const value = (entry[2] ?? '').replace(/^"(.*)"$/, '$1').trim();
    const key = (entry[1] ?? '').toLowerCase();
    if (key === 'name') out.name = value;
    if (key === 'email') out.email = value;
  }
  return out;
}

/** Author like git itself: repository config, then the user's global config files. */
async function author(repo: Repo): Promise<Author> {
  const local = {
    name: (await git.getConfig({ fs, dir: repo.dir, path: 'user.name' })) as string | undefined,
    email: (await git.getConfig({ fs, dir: repo.dir, path: 'user.email' })) as string | undefined,
  };
  const xdg = process.env['XDG_CONFIG_HOME'] ?? join(homedir(), '.config');
  const globals = await Promise.all(
    [join(homedir(), '.gitconfig'), join(xdg, 'git', 'config')].map((path) =>
      readFile(path, 'utf8').then(userFromGitConfig, () => ({}) as Partial<Author>),
    ),
  );
  const name = local.name ?? globals.find((g) => g.name)?.name;
  const email = local.email ?? globals.find((g) => g.email)?.email;
  if (!name || !email) {
    throw new BlackbearError(
      ErrorCode.ToolFailed,
      'Git 작성자 정보(user.name, user.email)가 없어 커밋할 수 없습니다. 사용자가 git config로 먼저 설정해야 합니다.',
    );
  }
  return { name, email };
}

function unchanged([, head, workdir, stage]: Row): boolean {
  return head === 1 && workdir === 1 && stage === 1;
}

/** Changes already in the index (anything that differs from HEAD there). */
function staged([, head, , stage]: Row): boolean {
  return !((head === 1 && stage === 1) || (head === 0 && stage === 0));
}

function letter([, head, workdir]: Row): string {
  if (workdir === 0) return 'D';
  return head === 0 ? 'A' : 'M';
}

/** Content hashes of the selected files as they are in the working tree (null = deleted). */
async function snapshot(repo: Repo, rows: readonly Row[]): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>();
  for (const row of rows) {
    const [filepath, , workdir] = row;
    out.set(
      filepath,
      workdir === 0 ? null : sha256(await readFile(join(repo.dir, ...filepath.split('/')))),
    );
  }
  return out;
}

interface Selection {
  rows: Row[];
  /** Files staged by someone else (they would end up in the commit). */
  foreign: string[];
}

async function select(
  repo: Repo,
  ctx: ToolContext,
  filters: readonly string[],
): Promise<Selection> {
  const matrix = (await git.statusMatrix({ fs, dir: repo.dir, cache: {} })) as Row[];
  const rows: Row[] = [];
  const foreign: string[] = [];
  for (const row of matrix) {
    if (unchanged(row)) continue;
    const path = toWorkspace(repo, row[0]);
    const chosen = path !== null && filters.some((f) => within(path, f));
    if (chosen && path !== null && inProjectDir(path)) {
      // Work records are never committed (ADR 0008); named on purpose: refuse.
      if (filters.includes(path)) throw projectDirError();
      continue;
    }
    if (chosen && path !== null) {
      const pattern = ctx.files.match(path);
      if (pattern) {
        // Named on purpose: refuse. Inside a named folder: leave it out.
        if (filters.includes(path)) throw new SensitiveFileError(pattern);
        continue;
      }
      rows.push(row);
    } else if (staged(row)) {
      foreign.push(path ?? row[0]);
    }
  }
  return { rows, foreign };
}

function projectDirError(): BlackbearError {
  return new BlackbearError(
    ErrorCode.ToolFailed,
    '.blackbear/ 의 작업 기록은 커밋하지 않습니다. 다른 파일만 커밋하세요.',
  );
}

function foreignError(foreign: readonly string[]): BlackbearError {
  return new BlackbearError(
    ErrorCode.ToolFailed,
    `요청하지 않은 파일 ${foreign.length}개가 이미 스테이징되어 있어 커밋하지 않았습니다(그 파일도 커밋에 들어가게 됨). 사용자에게 스테이징을 정리해 달라고 하세요.`,
  );
}

function messageArg(value: unknown): string {
  if (typeof value !== 'string' || value.trim() === '' || value.includes('\0')) {
    throw argsError('message 인자는 비어 있지 않은 문자열이어야 합니다.');
  }
  if (value.length > MESSAGE_MAX) throw argsError(`커밋 메시지는 ${MESSAGE_MAX}자까지입니다.`);
  return `${value.trim()}\n`;
}

function pathsArg(value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw argsError('paths 인자는 커밋할 파일·폴더 경로의 배열이어야 합니다.');
  }
  if (value.length > PATHS_MAX) throw argsError(`paths는 ${PATHS_MAX}개까지입니다.`);
  return value.map((v) => {
    if (typeof v !== 'string' || v === '') throw argsError('paths의 항목은 문자열이어야 합니다.');
    return v;
  });
}

async function prepareCommit(raw: unknown, ctx: ToolContext): Promise<PreparedCall> {
  const args = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
  const message = messageArg(args['message']);
  const filters = pathsArg(args['paths']).map((p) => pathFilter(ctx, p));
  const repo = await openRepo(ctx);
  const { rows, foreign } = await select(repo, ctx, filters);
  if (foreign.length > 0) throw foreignError(foreign);
  const missing = filters.filter(
    (f) => !rows.some((row) => within(toWorkspace(repo, row[0]) ?? '', f)),
  );
  if (rows.length === 0 || missing.length > 0) {
    throw new BlackbearError(
      ErrorCode.ToolFailed,
      `커밋할 변경이 없는 경로가 있습니다: ${(missing.length > 0 ? missing : filters).map((f) => f || '.').join(', ')}. git_status로 확인하세요.`,
    );
  }
  const who = await author(repo);
  const branch =
    (await git.currentBranch({ fs, dir: repo.dir }).catch(() => undefined)) ?? '(분리된 HEAD)';
  const before = await snapshot(repo, rows);
  const firstLine = message.split('\n')[0] ?? '';

  const prepared: PreparedCall = {
    details: {
      title: `Git 커밋 승인: ${firstLine.slice(0, 60)}`,
      lines: [
        '메시지:',
        ...message
          .trimEnd()
          .split('\n')
          .map((l) => `  ${l}`),
        '',
        `파일 ${rows.length}개 · 브랜치 ${branch}:`,
        ...rows.map((row) => `  ${letter(row)} ${toWorkspace(repo, row[0]) ?? row[0]}`),
        '',
        `작성자: ${who.name} <${who.email}>`,
        'Git 훅(pre-commit 등)은 실행되지 않고, push는 하지 않습니다.',
      ],
    },
    grantLabel: 'Git 커밋',
    run: async () => {
      // The person approved this exact set: re-check it right before committing.
      const now = await select(repo, ctx, filters);
      if (now.foreign.length > 0) throw foreignError(now.foreign);
      const same =
        now.rows.length === rows.length &&
        now.rows.every((row, i) => row.join() === rows[i]?.join());
      const after = same ? await snapshot(repo, now.rows) : null;
      if (!after || [...before].some(([path, hash]) => after.get(path) !== hash)) {
        throw new BlackbearError(
          ErrorCode.FileConflict,
          '승인한 뒤 파일이 바뀌어 커밋하지 않았습니다. git_status로 다시 확인하세요.',
        );
      }
      for (const [filepath, , workdir] of rows) {
        if (workdir === 0) await git.remove({ fs, dir: repo.dir, filepath });
        else await git.add({ fs, dir: repo.dir, filepath });
      }
      const oid = await git.commit({ fs, dir: repo.dir, message, author: who });
      prepared.outcome = { commit: oid.slice(0, 12), fileCount: rows.length };
      return `커밋했습니다: ${oid.slice(0, 7)} (파일 ${rows.length}개, 브랜치 ${branch}). push는 하지 않았습니다.`;
    },
  };
  return prepared;
}

export const gitCommitTool: Tool = {
  spec: {
    name: 'git_commit',
    description:
      '지정한 파일·폴더의 변경을 스테이징하고 로컬 저장소에 커밋합니다(push 안 함). ' +
      'Git 훅(pre-commit 등)은 실행되지 않습니다. 먼저 git_status로 변경 파일을 확인하고, ' +
      '사용자가 미리 스테이징한 다른 파일이 있으면 거부됩니다. 사용자 승인 후 커밋됩니다.',
    parameters: {
      type: 'object',
      properties: {
        message: { type: 'string', description: '커밋 메시지(첫 줄은 요약)' },
        paths: {
          type: 'array',
          items: { type: 'string' },
          description: '커밋할 파일·폴더(작업 디렉터리 기준). "."은 작업 디렉터리의 모든 변경',
        },
      },
      required: ['message', 'paths'],
      additionalProperties: false,
    },
  },
  trust: 'builtin',
  category: 'commit',
  capabilities: ['git.write'],
  summarize: (args) => {
    const message = (args as Record<string, unknown> | null)?.['message'];
    return typeof message === 'string' ? (message.split('\n')[0] ?? '') : '';
  },
  prepare: prepareCommit,
  async execute(args, ctx) {
    return (await prepareCommit(args, ctx)).run();
  },
};
