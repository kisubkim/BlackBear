// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { open, readFile, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import picomatch from 'picomatch';
import { BlackbearError, ErrorCode } from '@blackbear/shared';
import type { Tool } from './tools.js';
import { sha256 } from './changes.js';
import { argsError, isBinary, resolveInWorkspace, walk } from './workspace.js';

/**
 * Read-only file tools. All of them stay inside the workspace, never follow
 * symlinks out of it and skip sensitive files (workspace.ts).
 */

const READ_FILE_MAX_BYTES = 64 * 1024;
const LIST_MAX_ENTRIES = 500;
const WALK_MAX_ENTRIES = 20_000;
const GLOB_MAX_RESULTS = 200;
const SEARCH_MAX_MATCHES = 100;
const SEARCH_MAX_FILE_BYTES = 1024 * 1024;
const SEARCH_LINE_MAX = 200;

export type Args = Record<string, unknown>;

export function asArgs(args: unknown): Args {
  return typeof args === 'object' && args !== null ? (args as Args) : {};
}

export function stringArg(args: Args, name: string, required: true): string;
export function stringArg(args: Args, name: string, required?: false): string | undefined;
export function stringArg(args: Args, name: string, required = false): string | undefined {
  const value = args[name];
  if (value === undefined || value === null || value === '') {
    if (required) throw argsError(`${name} 인자가 필요합니다.`);
    return undefined;
  }
  if (typeof value !== 'string') throw argsError(`${name} 인자는 문자열이어야 합니다.`);
  return value;
}

function positiveInt(args: Args, name: string): number | undefined {
  const value = args[name];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    throw argsError(`${name} 인자는 1 이상의 정수여야 합니다.`);
  }
  return value;
}

const GLOB_MAX_LENGTH = 200;

/** Compiles a model-supplied glob; the length cap keeps the generated matcher small. */
function compileGlob(pattern: string): (path: string) => boolean {
  if (pattern.length > GLOB_MAX_LENGTH) throw argsError('glob 패턴이 너무 깁니다.');
  return picomatch(pattern.replaceAll('\\', '/'), { dot: true });
}

function hiddenNote(hidden: number): string {
  return hidden > 0 ? `\n(민감 파일 ${hidden}개는 제외했습니다)` : '';
}

/** Short path label for approvals and the transcript. */
function pathSummary(args: unknown, name = 'path'): string {
  const value = asArgs(args)[name];
  return typeof value === 'string' && value !== '' ? value : '.';
}

/** Reads a text file inside the workspace, optionally a line range. */
export const readFileTool: Tool = {
  spec: {
    name: 'read_file',
    description: `작업 디렉터리 안의 텍스트 파일을 읽습니다 (최대 ${READ_FILE_MAX_BYTES / 1024}KB). 줄 범위를 지정할 수 있습니다.`,
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '작업 디렉터리 기준 상대 경로' },
        startLine: { type: 'integer', minimum: 1, description: '시작 줄(1부터, 선택)' },
        endLine: { type: 'integer', minimum: 1, description: '끝 줄(포함, 선택)' },
      },
      required: ['path'],
      additionalProperties: false,
    },
  },
  trust: 'builtin',
  category: 'read',
  capabilities: ['fs.read'],
  summarize: (args) => pathSummary(args),
  async execute(raw, ctx) {
    const args = asArgs(raw);
    const path = stringArg(args, 'path', true);
    const startLine = positiveInt(args, 'startLine');
    const endLine = positiveInt(args, 'endLine');
    const target = await resolveInWorkspace(ctx.workspaceRoot, path, ctx.files);
    const info = await stat(target.absolute);
    if (!info.isFile()) throw new BlackbearError(ErrorCode.ToolFailed, '일반 파일이 아닙니다.');
    const ranged = startLine !== undefined || endLine !== undefined;
    // A line range may lie beyond the first 64 KB, so ranged reads look at more of the file.
    const limit = ranged ? SEARCH_MAX_FILE_BYTES : READ_FILE_MAX_BYTES;
    let buffer: Buffer;
    if (info.size <= SEARCH_MAX_FILE_BYTES) {
      // Small enough to edit: hash the whole file so edit_file can tell if it changes later.
      const whole = await readFile(target.absolute);
      ctx.changes?.noteRead(target.absolute, sha256(whole));
      buffer = whole.subarray(0, limit);
    } else {
      const handle = await open(target.absolute, 'r');
      try {
        buffer = Buffer.alloc(Math.min(info.size, limit));
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
        buffer = buffer.subarray(0, bytesRead);
      } finally {
        await handle.close();
      }
    }
    if (isBinary(buffer)) {
      throw new BlackbearError(ErrorCode.ToolFailed, '바이너리 파일은 읽을 수 없습니다.');
    }
    const text = buffer.toString('utf8');
    if (!ranged) {
      return info.size > limit ? `${text}\n…[${info.size - limit} bytes truncated]` : text;
    }
    const lines = text.split('\n');
    const from = (startLine ?? 1) - 1;
    const to = Math.min(lines.length, endLine ?? lines.length);
    if (from >= lines.length) return `(파일은 ${lines.length}줄입니다)`;
    let out = lines.slice(from, to).join('\n');
    if (Buffer.byteLength(out) > READ_FILE_MAX_BYTES) {
      out = `${Buffer.from(out).subarray(0, READ_FILE_MAX_BYTES).toString('utf8')}\n…[truncated]`;
    }
    return out;
  },
};

/** Lists one directory (not recursive). */
export const listDirTool: Tool = {
  spec: {
    name: 'list_dir',
    description: '작업 디렉터리 안의 폴더 하나의 항목(하위 폴더는 이름 뒤에 /)을 나열합니다.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '작업 디렉터리 기준 상대 경로(기본: 작업 디렉터리)' },
      },
      additionalProperties: false,
    },
  },
  trust: 'builtin',
  category: 'read',
  capabilities: ['fs.read'],
  summarize: (args) => pathSummary(args),
  async execute(raw, ctx) {
    const args = asArgs(raw);
    const dir = await resolveInWorkspace(
      ctx.workspaceRoot,
      stringArg(args, 'path') ?? '.',
      ctx.files,
    );
    const items = await readdir(dir.absolute, { withFileTypes: true }).catch(() => {
      throw new BlackbearError(ErrorCode.ToolFailed, '디렉터리가 아닙니다.');
    });
    items.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    const lines: string[] = [];
    let hidden = 0;
    for (const item of items) {
      const rel = dir.relative === '' ? item.name : `${dir.relative}/${item.name}`;
      if (ctx.files.match(rel)) {
        hidden++;
        continue;
      }
      if (lines.length >= LIST_MAX_ENTRIES) {
        lines.push(`…(${items.length - LIST_MAX_ENTRIES}개 더 있음)`);
        break;
      }
      if (item.isDirectory()) lines.push(`${item.name}/`);
      else if (item.isSymbolicLink()) lines.push(`${item.name} (링크)`);
      else if (item.isFile()) {
        const size = await stat(join(dir.absolute, item.name)).then(
          (s) => s.size,
          () => null,
        );
        lines.push(size === null ? item.name : `${item.name} (${size}B)`);
      }
    }
    return (lines.length === 0 ? '(비어 있음)' : lines.join('\n')) + hiddenNote(hidden);
  },
};

/** Finds files by glob pattern. */
export const globFilesTool: Tool = {
  spec: {
    name: 'glob_files',
    description: `glob 패턴(예: "src/**/*.ts")에 맞는 파일 경로를 찾습니다 (최대 ${GLOB_MAX_RESULTS}개, .gitignore 대상 제외).`,
    parameters: {
      type: 'object',
      properties: {
        pattern: { type: 'string', description: '작업 디렉터리 기준 glob 패턴' },
        path: { type: 'string', description: '검색을 시작할 하위 폴더(선택)' },
      },
      required: ['pattern'],
      additionalProperties: false,
    },
  },
  trust: 'builtin',
  category: 'read',
  capabilities: ['fs.read'],
  summarize: (args) => pathSummary(args, 'pattern'),
  async execute(raw, ctx) {
    const args = asArgs(raw);
    const pattern = stringArg(args, 'pattern', true);
    const start = await resolveInWorkspace(
      ctx.workspaceRoot,
      stringArg(args, 'path') ?? '.',
      ctx.files,
    );
    const test = compileGlob(pattern);
    const walked = await walk(ctx.workspaceRoot, {
      start: start.relative,
      files: ctx.files,
      maxEntries: WALK_MAX_ENTRIES,
      signal: ctx.signal,
    });
    const matches = walked.entries.filter((e) => e.kind === 'file' && test(e.path));
    const shown = matches.slice(0, GLOB_MAX_RESULTS).map((e) => e.path);
    let out = shown.length === 0 ? '(일치하는 파일 없음)' : shown.join('\n');
    if (matches.length > shown.length) out += `\n…(${matches.length - shown.length}개 더 있음)`;
    if (walked.truncated) out += '\n(파일이 많아 일부만 검사했습니다)';
    return out + hiddenNote(walked.hidden);
  },
};

/** Literal text search (no regular expressions, so a pattern cannot hang the process). */
export const searchTextTool: Tool = {
  spec: {
    name: 'search_text',
    description: `파일 내용에서 문자열을 찾아 "경로:줄: 내용" 형식으로 반환합니다 (정규식 아님, 최대 ${SEARCH_MAX_MATCHES}건, .gitignore 대상 제외).`,
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '찾을 문자열' },
        path: { type: 'string', description: '검색할 하위 폴더(선택)' },
        glob: { type: 'string', description: '파일 경로 glob 필터(선택, 예: "**/*.ts")' },
        caseSensitive: { type: 'boolean', description: '대소문자 구분(기본: false)' },
      },
      required: ['query'],
      additionalProperties: false,
    },
  },
  trust: 'builtin',
  category: 'read',
  capabilities: ['fs.read'],
  summarize: (args) => {
    const query = asArgs(args)['query'];
    return typeof query === 'string' ? `"${query.slice(0, 40)}"` : '';
  },
  async execute(raw, ctx) {
    const args = asArgs(raw);
    const query = stringArg(args, 'query', true);
    const globPattern = stringArg(args, 'glob');
    const caseSensitive = args['caseSensitive'] === true;
    const start = await resolveInWorkspace(
      ctx.workspaceRoot,
      stringArg(args, 'path') ?? '.',
      ctx.files,
    );
    const test = globPattern ? compileGlob(globPattern) : null;
    const needle = caseSensitive ? query : query.toLowerCase();
    const walked = await walk(ctx.workspaceRoot, {
      start: start.relative,
      files: ctx.files,
      maxEntries: WALK_MAX_ENTRIES,
      signal: ctx.signal,
    });
    const out: string[] = [];
    let total = 0;
    for (const entry of walked.entries) {
      if (ctx.signal.aborted) break;
      if (entry.kind !== 'file' || (test && !test(entry.path))) continue;
      const info = await stat(entry.absolute).catch(() => null);
      if (!info || info.size > SEARCH_MAX_FILE_BYTES) continue;
      const buffer = await readFile(entry.absolute).catch(() => null);
      if (!buffer || isBinary(buffer)) continue;
      const lines = buffer.toString('utf8').split('\n');
      for (const [i, line] of lines.entries()) {
        const hay = caseSensitive ? line : line.toLowerCase();
        if (!hay.includes(needle)) continue;
        total++;
        if (out.length < SEARCH_MAX_MATCHES) {
          const text = line.trim();
          const cut = text.length > SEARCH_LINE_MAX ? `${text.slice(0, SEARCH_LINE_MAX)}…` : text;
          out.push(`${entry.path}:${i + 1}: ${cut}`);
        }
      }
    }
    let result = out.length === 0 ? '(일치하는 내용 없음)' : out.join('\n');
    if (total > out.length) result += `\n…(${total - out.length}건 더 있음)`;
    if (walked.truncated) result += '\n(파일이 많아 일부만 검색했습니다)';
    return result + hiddenNote(walked.hidden);
  },
};
