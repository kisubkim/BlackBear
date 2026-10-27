// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { createHash, randomBytes } from 'node:crypto';
import { chmod, lstat, mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { BlackbearError, ErrorCode } from '@blackbear/shared';
import type { ChangePreview } from '@blackbear/policy';

/**
 * File changes of one session: the last-read hash per file (stale-read
 * check), conflict detection right before writing, atomic replacement,
 * backups of the original and `/undo` (ADR 0005 §3-4).
 */

export function sha256(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex');
}

/** A write prepared for approval: nothing has touched the disk yet. */
export interface FileChange {
  tool: string;
  absolute: string;
  /** Workspace-relative path with "/" separators. */
  relative: string;
  created: boolean;
  /** Hash of the file when the change was prepared; null for a new file. */
  beforeHash: string | null;
  after: Buffer;
  preview: ChangePreview;
}

export interface ChangeRecord {
  seq: number;
  tool: string;
  relative: string;
  absolute: string;
  created: boolean;
  added: number;
  removed: number;
  /** Hash right after Blackbear wrote the file; undo requires the file to still match it. */
  afterHash: string;
  at: Date;
  undone: boolean;
}

export type ChangeState = 'current' | 'modified' | 'missing' | 'undone';

export interface ChangeJournalOptions {
  /**
   * Folder for backups of the originals (created on first use, owner-only).
   * Without one, originals are kept in memory, up to `maxMemoryBytes`.
   */
  backupDir?: string | undefined;
  /** Memory limit for originals without a backup folder (default MAX_MEMORY_BACKUP_BYTES). */
  maxMemoryBytes?: number;
}

async function currentHash(absolute: string): Promise<string | null> {
  try {
    return sha256(await readFile(absolute));
  } catch {
    return null;
  }
}

/**
 * Replaces a file atomically: write a temporary file in the same folder, then
 * rename it over the target. The original's permission bits are kept.
 */
export async function writeAtomic(absolute: string, data: Buffer): Promise<void> {
  const dir = dirname(absolute);
  await mkdir(dir, { recursive: true });
  const mode = await stat(absolute).then(
    (s) => s.mode & 0o777,
    () => undefined,
  );
  const tmp = join(dir, `.${basename(absolute)}.bb-${randomBytes(4).toString('hex')}.tmp`);
  try {
    await writeFile(tmp, data, { flag: 'wx', ...(mode === undefined ? {} : { mode }) });
    if (mode !== undefined && process.platform !== 'win32') await chmod(tmp, mode);
    await rename(tmp, absolute);
  } catch (err) {
    await unlink(tmp).catch(() => undefined);
    throw err;
  }
}

/** Most memory the in-memory backups (no backup folder) may take. */
export const MAX_MEMORY_BACKUP_BYTES = 32 * 1024 * 1024;

export class ChangeJournal {
  private readonly reads = new Map<string, string>();
  private readonly records: ChangeRecord[] = [];
  /** Originals kept in memory when there is no backup folder. */
  private readonly memory = new Map<number, Buffer>();
  private memoryBytes = 0;
  private seq = 0;

  constructor(private readonly options: ChangeJournalOptions = {}) {}

  /** Remembers the content hash of a file the model has just read. */
  noteRead(absolute: string, hash: string): void {
    this.reads.set(absolute, hash);
  }

  /** Hash of the file as the model last saw it, if it read the file in this session. */
  lastRead(absolute: string): string | undefined {
    return this.reads.get(absolute);
  }

  list(): readonly ChangeRecord[] {
    return this.records;
  }

  /** Whether a recorded change is still what is on disk. */
  async state(record: ChangeRecord): Promise<ChangeState> {
    if (record.undone) return 'undone';
    const hash = await currentHash(record.absolute);
    if (hash === null) return 'missing';
    return hash === record.afterHash ? 'current' : 'modified';
  }

  /**
   * Writes a prepared change. The file is hashed again right before writing:
   * if it differs from when the preview was made, nothing is written.
   */
  async apply(change: FileChange): Promise<ChangeRecord> {
    const info = await lstat(change.absolute).catch(() => null);
    if (change.created ? info !== null : info === null || info.isSymbolicLink()) {
      throw conflict();
    }
    let original: Buffer | null = null;
    if (!change.created) {
      original = await readFile(change.absolute);
      if (sha256(original) !== change.beforeHash) throw conflict();
    }
    const seq = ++this.seq;
    if (original) await this.backup(seq, original);
    await writeAtomic(change.absolute, change.after);
    const afterHash = sha256(change.after);
    this.reads.set(change.absolute, afterHash);
    const record: ChangeRecord = {
      seq,
      tool: change.tool,
      relative: change.relative,
      absolute: change.absolute,
      created: change.created,
      added: change.preview.added,
      removed: change.preview.removed,
      afterHash,
      at: new Date(),
      undone: false,
    };
    this.records.push(record);
    return record;
  }

  /** The change `/undo` would revert: the latest one not yet undone. */
  lastUndoable(): ChangeRecord | undefined {
    return this.records.findLast((r) => !r.undone);
  }

  /**
   * Reverts the latest change: restores the backup, or deletes a file
   * Blackbear created. Refused when someone changed the file afterwards.
   */
  async undoLast(): Promise<ChangeRecord> {
    const record = this.lastUndoable();
    if (!record) throw new BlackbearError(ErrorCode.UndoRefused, '되돌릴 변경이 없습니다.');
    const state = await this.state(record);
    if (state !== 'current') {
      throw new BlackbearError(
        ErrorCode.UndoRefused,
        state === 'missing'
          ? `${record.relative} 파일이 없어 되돌릴 수 없습니다.`
          : `${record.relative} 파일이 Blackbear가 쓴 뒤 바뀌어 되돌리지 않았습니다.`,
      );
    }
    if (record.created) {
      await unlink(record.absolute);
      this.reads.delete(record.absolute);
    } else {
      const original = await this.restoreSource(record.seq);
      await writeAtomic(record.absolute, original);
      this.reads.set(record.absolute, sha256(original));
    }
    record.undone = true;
    return record;
  }

  private backupPath(seq: number): string | null {
    const dir = this.options.backupDir;
    return dir ? join(dir, String(seq).padStart(4, '0')) : null;
  }

  private async backup(seq: number, original: Buffer): Promise<void> {
    const path = this.backupPath(seq);
    if (!path) {
      this.memory.set(seq, original);
      this.memoryBytes += original.length;
      // Without a backup folder (--ephemeral) the originals live in memory: the
      // oldest are let go past the limit, and only those changes cannot be undone.
      for (const [old, data] of this.memory) {
        if (
          this.memoryBytes <= (this.options.maxMemoryBytes ?? MAX_MEMORY_BACKUP_BYTES) ||
          old === seq
        )
          break;
        this.memory.delete(old);
        this.memoryBytes -= data.length;
      }
      return;
    }
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    await writeFile(path, original, { mode: 0o600 });
  }

  private async restoreSource(seq: number): Promise<Buffer> {
    const path = this.backupPath(seq);
    const data = path ? await readFile(path).catch(() => null) : (this.memory.get(seq) ?? null);
    if (!data) throw new BlackbearError(ErrorCode.UndoRefused, '백업을 찾을 수 없습니다.');
    return data;
  }
}

function conflict(): BlackbearError {
  return new BlackbearError(
    ErrorCode.FileConflict,
    '승인 화면을 만든 뒤 파일이 바뀌어 쓰지 않았습니다. 파일을 다시 읽고 변경을 다시 준비하세요.',
  );
}
