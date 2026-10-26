// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { SensitivePathMatcher } from '@blackbear/policy';
import { resolveInWorkspace } from './workspace.js';

/**
 * Project files Blackbear reads from the workspace on every turn (ADR 0008):
 * the project instructions and the state of the work, plus a list of session
 * records the model may open with read_file. They are read through the same
 * path checks as the file tools (workspace boundary, sensitive files).
 */
export const PROJECT_INSTRUCTIONS_FILE = 'BLACKBEAR.md';
export const PROJECT_STATUS_FILE = '.blackbear/STATUS.md';
export const PROJECT_SESSIONS_DIR = '.blackbear/sessions';
/** Folder of the work records; it ignores itself in Git (`.blackbear/.gitignore` = "*"). */
export const PROJECT_DIR = '.blackbear';

/** True for a path (workspace-relative, "/" separators) inside `.blackbear/`. */
export function inProjectDir(path: string): boolean {
  const p = path.toLowerCase();
  return p === PROJECT_DIR || p.startsWith(`${PROJECT_DIR}/`);
}

/**
 * Project files Blackbear writes without asking (ADR 0008): BLACKBEAR.md and
 * Markdown files under `.blackbear/`.
 */
export function isProjectFilePath(path: string): boolean {
  const p = path.toLowerCase();
  return p === PROJECT_INSTRUCTIONS_FILE.toLowerCase() || (inProjectDir(p) && p.endsWith('.md'));
}

/**
 * Makes `.blackbear/` ignore itself in Git, so work records are never
 * committed by accident. An existing ignore file is left as it is.
 */
export async function ensureProjectDirIgnored(workspaceRoot: string): Promise<void> {
  const dir = join(workspaceRoot, PROJECT_DIR);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, '.gitignore'), '# Blackbear 작업 기록 - 커밋하지 않음\n*\n', {
    flag: 'wx',
  }).catch((err: NodeJS.ErrnoException) => {
    if (err.code !== 'EEXIST') throw err;
  });
}

/** Size limits: these files go into every request, so they must stay short. */
export const MAX_INSTRUCTIONS_CHARS = 16_000;
export const MAX_STATUS_CHARS = 8_000;
/** Session records listed by name (newest first); the model reads them on demand. */
export const RECENT_SESSION_RECORDS = 5;

export interface ProjectFile {
  /** Workspace-relative path. */
  path: string;
  text: string;
  /** Characters in the file (before truncation). */
  chars: number;
  truncated: boolean;
  modifiedAt: Date;
}

export interface ProjectFiles {
  instructions: ProjectFile | null;
  status: ProjectFile | null;
  /** Newest session records first (workspace-relative paths), at most RECENT_SESSION_RECORDS. */
  sessions: readonly string[];
  sessionCount: number;
}

export const NO_PROJECT_FILES: ProjectFiles = {
  instructions: null,
  status: null,
  sessions: [],
  sessionCount: 0,
};

async function readProjectFile(
  root: string,
  path: string,
  limit: number,
  files: SensitivePathMatcher,
): Promise<ProjectFile | null> {
  try {
    const resolved = await resolveInWorkspace(root, path, files);
    const info = await stat(resolved.absolute);
    if (!info.isFile()) return null;
    const raw = await readFile(resolved.absolute, 'utf8');
    // A byte order mark is not part of the text (compared by code point, see AGENTS.md §4).
    const text = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
    return {
      path,
      text: text.length > limit ? text.slice(0, limit) : text,
      chars: text.length,
      truncated: text.length > limit,
      modifiedAt: info.mtime,
    };
  } catch {
    // Missing, unreadable, outside the workspace or sensitive: simply not used.
    return null;
  }
}

async function sessionRecords(
  root: string,
  files: SensitivePathMatcher,
): Promise<{ recent: string[]; count: number }> {
  try {
    const dir = await resolveInWorkspace(root, PROJECT_SESSIONS_DIR, files);
    const names = (await readdir(dir.absolute))
      .filter((n) => n.toLowerCase().endsWith('.md'))
      .filter((n) => files.match(`${PROJECT_SESSIONS_DIR}/${n}`) === null)
      .sort()
      .reverse();
    return {
      recent: names.slice(0, RECENT_SESSION_RECORDS).map((n) => `${PROJECT_SESSIONS_DIR}/${n}`),
      count: names.length,
    };
  } catch {
    return { recent: [], count: 0 };
  }
}

/** Reads the project files of `workspaceRoot`; anything missing is null or empty. */
export async function readProjectFiles(
  workspaceRoot: string,
  files: SensitivePathMatcher,
): Promise<ProjectFiles> {
  const [instructions, status, sessions] = await Promise.all([
    readProjectFile(workspaceRoot, PROJECT_INSTRUCTIONS_FILE, MAX_INSTRUCTIONS_CHARS, files),
    readProjectFile(workspaceRoot, PROJECT_STATUS_FILE, MAX_STATUS_CHARS, files),
    sessionRecords(workspaceRoot, files),
  ]);
  return { instructions, status, sessions: sessions.recent, sessionCount: sessions.count };
}
