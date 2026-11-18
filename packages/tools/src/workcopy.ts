// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { BlackbearError, ErrorCode } from '@blackbear/shared';
import type { SensitivePathMatcher } from '@blackbear/policy';
import { sha256 } from './changes.js';
import type { FileChange } from './changes.js';
import { capDiffLines, lineDiff } from './diff.js';
import { isBinary, walk } from './workspace.js';

/**
 * Work copies (ADR 0026): a copy of the workspace where a background task or
 * a writing sub-agent changes files without touching the workspace. The copy
 * holds what a listing would show: `.gitignore`d files, `.git`,
 * `node_modules` and sensitive files (.env, keys…) are left out. Afterwards
 * the changes are compared with the state at copy time and applied to the
 * workspace through the change journal (approval, conflict check, backup,
 * /undo). A file someone changed in the workspace meanwhile is a conflict and
 * is never overwritten.
 */

export interface WorkcopyLimits {
  maxFiles: number;
  maxBytes: number;
}

export const WORKCOPY_LIMITS: WorkcopyLimits = { maxFiles: 20_000, maxBytes: 500 * 1024 * 1024 };

export interface Workcopy {
  /** The workspace it was copied from. */
  workspace: string;
  /** The copy. */
  root: string;
  /** Workspace-relative path → SHA-256 at copy time. */
  base: Readonly<Record<string, string>>;
}

export type WorkcopyChangeKind = 'added' | 'modified' | 'deleted';

export interface WorkcopyChange {
  /** Workspace-relative path with "/" separators. */
  path: string;
  kind: WorkcopyChangeKind;
  binary: boolean;
  /** Line counts against the workspace as it is now (0 for binary files). */
  added: number;
  removed: number;
}

export interface ApplyPlan {
  /** Ready for ChangeJournal.apply, after approval. */
  changes: FileChange[];
  /** Changed in the workspace since the copy was made; left alone. */
  conflicts: string[];
  /** Not applied, with the reason (deletions are left to the person). */
  skipped: { path: string; reason: string }[];
}

const tooLarge = (what: string): BlackbearError =>
  new BlackbearError(
    ErrorCode.ToolFailed,
    `작업 폴더가 커서 복사본을 만들지 않았습니다(${what}). 복사본 없이 진행하거나(/task add --here) 작업 범위를 줄이세요.`,
  );

/** Copies the workspace into `root` (which must not exist yet). */
export async function createWorkcopy(
  workspace: string,
  root: string,
  files: SensitivePathMatcher,
  signal: AbortSignal,
  limits: WorkcopyLimits = WORKCOPY_LIMITS,
): Promise<Workcopy> {
  const listed = await walk(workspace, {
    start: '',
    files,
    maxEntries: limits.maxFiles * 4,
    signal,
  });
  if (listed.truncated) throw tooLarge(`항목 ${limits.maxFiles * 4}개 넘음`);
  const fileEntries = listed.entries.filter((e) => e.kind === 'file');
  if (fileEntries.length > limits.maxFiles) throw tooLarge(`파일 ${limits.maxFiles}개 넘음`);
  await mkdir(root, { recursive: true, mode: 0o700 });
  const base: Record<string, string> = {};
  let bytes = 0;
  for (const entry of fileEntries) {
    if (signal.aborted) throw new BlackbearError(ErrorCode.AgentCancelled, '중단됨');
    const data = await readFile(entry.absolute);
    bytes += data.length;
    if (bytes > limits.maxBytes) {
      await rm(root, { recursive: true, force: true });
      throw tooLarge(`${Math.round(limits.maxBytes / 1024 / 1024)}MB 넘음`);
    }
    const target = join(root, entry.path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, data);
    base[entry.path] = sha256(data);
  }
  const copy: Workcopy = { workspace: resolve(workspace), root: resolve(root), base };
  // Kept next to the copy so a later run (or a person) can still compare it.
  await writeFile(`${copy.root}.json`, JSON.stringify(copy), { mode: 0o600 });
  return copy;
}

async function hashOf(path: string): Promise<string | null> {
  try {
    return sha256(await readFile(path));
  } catch {
    return null;
  }
}

/** Inside `root`, or null for anything that would leave it. */
function inside(root: string, path: string): string | null {
  const absolute = resolve(root, path);
  const rel = relative(root, absolute);
  return rel === '' || rel.startsWith('..') || isAbsolute(rel) ? null : absolute;
}

/** Files the copy has added, changed or removed since it was made. */
export async function workcopyChanges(
  copy: Workcopy,
  files: SensitivePathMatcher,
  signal: AbortSignal,
): Promise<WorkcopyChange[]> {
  const listed = await walk(copy.root, {
    start: '',
    files,
    maxEntries: WORKCOPY_LIMITS.maxFiles * 8,
    signal,
  });
  const seen = new Set<string>();
  const out: WorkcopyChange[] = [];
  for (const entry of listed.entries) {
    if (entry.kind !== 'file') continue;
    seen.add(entry.path);
    const after = await readFile(entry.absolute);
    const was = copy.base[entry.path];
    if (was === sha256(after)) continue;
    const binary = isBinary(after);
    let added = 0;
    let removed = 0;
    if (!binary) {
      const target = inside(copy.workspace, entry.path);
      const now = target ? await readFile(target).catch(() => null) : null;
      const d = lineDiff(
        now && !isBinary(now) ? now.toString('utf8').replaceAll('\r\n', '\n') : '',
        after.toString('utf8').replaceAll('\r\n', '\n'),
      );
      added = d.added;
      removed = d.removed;
    }
    out.push({
      path: entry.path,
      kind: was === undefined ? 'added' : 'modified',
      binary,
      added,
      removed,
    });
  }
  for (const path of Object.keys(copy.base)) {
    if (!seen.has(path)) out.push({ path, kind: 'deleted', binary: false, added: 0, removed: 0 });
  }
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

/**
 * Turns the copy's changes into writes for the workspace. Each one is checked
 * against the workspace as it is now: a file that changed (or appeared)
 * there since the copy was made is a conflict.
 */
export async function planApply(
  copy: Workcopy,
  changes: readonly WorkcopyChange[],
  tool: string,
): Promise<ApplyPlan> {
  const plan: ApplyPlan = { changes: [], conflicts: [], skipped: [] };
  for (const c of changes) {
    if (c.kind === 'deleted') {
      plan.skipped.push({ path: c.path, reason: '삭제는 적용하지 않음(필요하면 직접 지우세요)' });
      continue;
    }
    const absolute = inside(copy.workspace, c.path);
    const source = inside(copy.root, c.path);
    if (!absolute || !source) {
      plan.skipped.push({ path: c.path, reason: '작업 폴더 밖 경로' });
      continue;
    }
    const current = await hashOf(absolute);
    const was = copy.base[c.path] ?? null;
    if (current !== was) {
      plan.conflicts.push(c.path);
      continue;
    }
    const after = await readFile(source);
    const before = current === null ? '' : (await readFile(absolute)).toString('utf8');
    const diff = c.binary
      ? { added: 0, removed: 0, lines: ['(바이너리 파일)'] }
      : lineDiff(before.replaceAll('\r\n', '\n'), after.toString('utf8').replaceAll('\r\n', '\n'));
    plan.changes.push({
      tool,
      absolute,
      relative: c.path,
      created: current === null,
      beforeHash: current,
      after,
      preview: {
        path: c.path,
        created: current === null,
        added: diff.added,
        removed: diff.removed,
        lines: capDiffLines(diff.lines),
      },
    });
  }
  return plan;
}

export async function removeWorkcopy(copy: Pick<Workcopy, 'root'>): Promise<void> {
  await rm(copy.root, { recursive: true, force: true });
  await rm(`${copy.root}.json`, { force: true });
}
