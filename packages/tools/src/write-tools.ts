// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { readFile } from 'node:fs/promises';
import { BlackbearError, ErrorCode } from '@blackbear/shared';
import type { ChangeJournal, FileChange } from './changes.js';
import { sha256 } from './changes.js';
import { capDiffLines, lineDiff } from './diff.js';
import { asArgs, stringArg } from './fs-tools.js';
import type { Args } from './fs-tools.js';
import type { PreparedCall, Tool, ToolContext } from './tools.js';
import { argsError, isBinary, resolveForWrite } from './workspace.js';

/**
 * Write tools (ADR 0005 §1). Each call is prepared first (checked, the new
 * content and a diff computed, the file hashed) so the person approves the
 * actual change; the write itself goes through the session's ChangeJournal,
 * which re-checks the hash, backs up the original and replaces atomically.
 */

/** Largest file that can be edited. */
export const WRITE_MAX_FILE_BYTES = 1024 * 1024;
/** Largest amount of new text in one call. */
export const WRITE_MAX_CHANGE_BYTES = 64 * 1024;
const MAX_EDITS = 20;

const BOM = '﻿';
// ignoreBOM keeps a leading BOM in the text, so it is written back unchanged.
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

function journal(ctx: ToolContext): ChangeJournal {
  if (!ctx.changes)
    throw new BlackbearError(ErrorCode.ToolFailed, '이 실행에서는 파일 쓰기를 쓸 수 없습니다.');
  return ctx.changes;
}

/** Decodes a file as UTF-8 text; binary files and other encodings are refused. */
function decodeText(buffer: Buffer): string {
  if (isBinary(buffer))
    throw new BlackbearError(ErrorCode.ToolFailed, '바이너리 파일은 수정할 수 없습니다.');
  try {
    return utf8.decode(buffer);
  } catch {
    throw new BlackbearError(ErrorCode.ToolFailed, 'UTF-8 텍스트 파일만 수정할 수 있습니다.');
  }
}

/** Text arguments where an empty string is a valid value (e.g. deleting text). */
function textArg(args: Args, name: string): string {
  const value = args[name];
  if (typeof value !== 'string') throw argsError(`${name} 인자는 문자열이어야 합니다.`);
  return value;
}

function prepared(ctx: ToolContext, change: FileChange): PreparedCall {
  const { preview } = change;
  return {
    preview,
    grantKey: `write:${change.relative.toLowerCase()}`,
    grantLabel: `${change.relative} 쓰기`,
    run: async () => {
      await journal(ctx).apply(change);
      const what = change.created ? '만들었습니다' : '수정했습니다';
      return `${change.relative} 파일을 ${what} (+${preview.added} -${preview.removed}).`;
    },
  };
}

function diffPreview(path: string, created: boolean, before: string, after: string) {
  const diff = lineDiff(before.replaceAll('\r\n', '\n'), after.replaceAll('\r\n', '\n'));
  return {
    path,
    created,
    added: diff.added,
    removed: diff.removed,
    lines: capDiffLines(diff.lines),
  };
}

function editList(args: Args): { oldText: string; newText: string }[] {
  const raw = args['edits'];
  if (raw === undefined || raw === null) {
    return [{ oldText: textArg(args, 'old_string'), newText: textArg(args, 'new_string') }];
  }
  if (!Array.isArray(raw) || raw.length === 0)
    throw argsError('edits 인자는 비어 있지 않은 배열이어야 합니다.');
  if (raw.length > MAX_EDITS) throw argsError(`edits는 한 번에 ${MAX_EDITS}개까지입니다.`);
  return raw.map((item) => {
    const edit = asArgs(item);
    return { oldText: textArg(edit, 'old_string'), newText: textArg(edit, 'new_string') };
  });
}

function occurrences(haystack: string, needle: string): number {
  let count = 0;
  for (let at = haystack.indexOf(needle); at !== -1; at = haystack.indexOf(needle, at + 1)) {
    count++;
    if (count > 1) break;
  }
  return count;
}

/**
 * Applies search/replace edits in order. Each old string must occur exactly
 * once in the text as it is at that point. Files with CRLF line breaks are
 * matched and written back with CRLF; a file mixing both is matched as is.
 */
export function applyEdits(
  text: string,
  edits: readonly { oldText: string; newText: string }[],
): string {
  const crlf = text.includes('\r\n');
  const mixed = crlf && /(^|[^\r])\n/.test(text);
  const normalize = crlf && !mixed;
  let work = normalize ? text.replaceAll('\r\n', '\n') : text;
  for (const [i, edit] of edits.entries()) {
    const label = edits.length > 1 ? `edits[${i}]: ` : '';
    const oldText = normalize ? edit.oldText.replaceAll('\r\n', '\n') : edit.oldText;
    const newText = normalize ? edit.newText.replaceAll('\r\n', '\n') : edit.newText;
    if (oldText === '') throw argsError(`${label}old_string이 비어 있습니다.`);
    if (oldText === newText) throw argsError(`${label}old_string과 new_string이 같습니다.`);
    const count = occurrences(work, oldText);
    if (count === 0) {
      throw new BlackbearError(
        ErrorCode.ToolFailed,
        `${label}old_string을 파일에서 찾지 못했습니다. read_file로 현재 내용을 확인하고 공백·줄바꿈까지 그대로 적으세요.`,
      );
    }
    if (count > 1) {
      throw new BlackbearError(
        ErrorCode.ToolFailed,
        `${label}old_string이 파일에 여러 번 나옵니다. 앞뒤 줄을 더 넣어 한 곳만 가리키게 하세요.`,
      );
    }
    const at = work.indexOf(oldText);
    work = work.slice(0, at) + newText + work.slice(at + oldText.length);
  }
  return normalize ? work.replaceAll('\n', '\r\n') : work;
}

/** Replaces text that occurs exactly once (search/replace), one or more edits per call. */
export const editFileTool: Tool = {
  spec: {
    name: 'edit_file',
    description:
      '기존 텍스트 파일에서 정확히 한 번 나오는 문자열(old_string)을 new_string으로 바꿉니다. ' +
      '먼저 read_file로 현재 내용을 읽고, 공백과 줄바꿈까지 그대로 적으세요. ' +
      '여러 곳을 바꿀 때는 edits 배열을 씁니다. 변경은 사용자 승인 후 적용됩니다.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '작업 디렉터리 기준 상대 경로' },
        old_string: {
          type: 'string',
          description: '바꿀 기존 문자열(파일에 정확히 한 번 나와야 함)',
        },
        new_string: { type: 'string', description: '새 문자열(빈 문자열이면 삭제)' },
        edits: {
          type: 'array',
          description: '여러 곳을 바꿀 때: 순서대로 적용할 {old_string, new_string} 목록',
          items: {
            type: 'object',
            properties: {
              old_string: { type: 'string' },
              new_string: { type: 'string' },
            },
            required: ['old_string', 'new_string'],
            additionalProperties: false,
          },
        },
      },
      required: ['path'],
      additionalProperties: false,
    },
  },
  trust: 'builtin',
  category: 'write',
  capabilities: ['fs.write'],
  summarize: (args) => {
    const path = asArgs(args)['path'];
    return typeof path === 'string' ? path : '';
  },
  async prepare(raw, ctx) {
    const args = asArgs(raw);
    const changes = journal(ctx);
    const target = await resolveForWrite(
      ctx.workspaceRoot,
      stringArg(args, 'path', true),
      ctx.files,
    );
    if (!target.exists) {
      throw new BlackbearError(
        ErrorCode.ToolFailed,
        '파일이 없습니다. 새 파일은 create_file로 만드세요.',
      );
    }
    const edits = editList(args);
    const newBytes = edits.reduce((sum, e) => sum + Buffer.byteLength(e.newText), 0);
    if (newBytes > WRITE_MAX_CHANGE_BYTES) {
      throw argsError(`한 번에 바꿀 수 있는 내용은 ${WRITE_MAX_CHANGE_BYTES / 1024}KB까지입니다.`);
    }
    const before = await readFile(target.absolute);
    if (before.length > WRITE_MAX_FILE_BYTES) {
      throw new BlackbearError(
        ErrorCode.ToolFailed,
        `${WRITE_MAX_FILE_BYTES / 1024 / 1024}MB보다 큰 파일은 수정할 수 없습니다.`,
      );
    }
    const beforeHash = sha256(before);
    const lastRead = changes.lastRead(target.absolute);
    if (lastRead !== undefined && lastRead !== beforeHash) {
      throw new BlackbearError(
        ErrorCode.FileConflict,
        '마지막으로 읽은 뒤 파일이 바뀌었습니다. read_file로 다시 읽은 다음 수정하세요.',
      );
    }
    const decoded = decodeText(before);
    const bom = decoded.startsWith(BOM);
    const text = bom ? decoded.slice(1) : decoded;
    const result = applyEdits(text, edits);
    const after = Buffer.from((bom ? BOM : '') + result, 'utf8');
    if (after.length > WRITE_MAX_FILE_BYTES) {
      throw new BlackbearError(ErrorCode.ToolFailed, '수정 결과가 파일 크기 상한을 넘습니다.');
    }
    const call = prepared(ctx, {
      tool: 'edit_file',
      absolute: target.absolute,
      relative: target.relative,
      created: false,
      beforeHash,
      after,
      preview: diffPreview(target.relative, false, text, result),
    });
    // Nothing of the old text is left: treat it as an overwrite (ADR 0008).
    const oldLines = text.split('\n').filter((l) => l.trim() !== '').length;
    const removed = call.preview?.removed ?? 0;
    return oldLines > 0 && removed >= oldLines ? { ...call, replacesAll: true } : call;
  },
  async execute(args, ctx) {
    return (await editFileTool.prepare?.(args, ctx))?.run() ?? '';
  },
};

/** Creates a new text file; an existing file is never overwritten. */
export const createFileTool: Tool = {
  spec: {
    name: 'create_file',
    description:
      `새 텍스트 파일을 만듭니다(필요한 폴더도 만듦, 최대 ${WRITE_MAX_CHANGE_BYTES / 1024}KB). ` +
      '이미 있는 파일은 덮어쓰지 않으니 edit_file을 쓰세요. 사용자 승인 후 만들어집니다.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '작업 디렉터리 기준 상대 경로' },
        content: { type: 'string', description: '파일 내용 전체' },
      },
      required: ['path', 'content'],
      additionalProperties: false,
    },
  },
  trust: 'builtin',
  category: 'write',
  capabilities: ['fs.write'],
  summarize: (args) => {
    const path = asArgs(args)['path'];
    return typeof path === 'string' ? path : '';
  },
  async prepare(raw, ctx) {
    const args = asArgs(raw);
    journal(ctx);
    const target = await resolveForWrite(
      ctx.workspaceRoot,
      stringArg(args, 'path', true),
      ctx.files,
    );
    if (target.exists) {
      throw new BlackbearError(
        ErrorCode.ToolFailed,
        '이미 있는 파일입니다. 기존 파일은 edit_file로 수정하세요.',
      );
    }
    const content = textArg(args, 'content');
    if (content.includes('\0')) throw argsError('내용에 NUL 문자가 있습니다(텍스트만 쓸 수 있음).');
    const after = Buffer.from(content, 'utf8');
    if (after.length > WRITE_MAX_CHANGE_BYTES) {
      throw argsError(`새 파일은 ${WRITE_MAX_CHANGE_BYTES / 1024}KB까지 만들 수 있습니다.`);
    }
    return prepared(ctx, {
      tool: 'create_file',
      absolute: target.absolute,
      relative: target.relative,
      created: true,
      beforeHash: null,
      after,
      preview: diffPreview(target.relative, true, '', content),
    });
  },
  async execute(args, ctx) {
    return (await createFileTool.prepare?.(args, ctx))?.run() ?? '';
  },
};
