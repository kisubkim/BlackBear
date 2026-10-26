// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { BlackbearError, ErrorCode } from '@blackbear/shared';
import type { ChatMessage, ToolCall } from '@blackbear/providers';

/** Bumped whenever the schema changes; `migrate` upgrades older files in place. */
export const SESSION_SCHEMA_VERSION = 1;
const DAY_MS = 24 * 60 * 60 * 1000;
const TITLE_MAX = 60;
const PREVIEW_MAX = 120;

function shorten(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

export interface SessionMeta {
  model: string;
  mode: string;
}

export interface SessionSummary {
  id: string;
  title: string;
  createdAt: Date;
  updatedAt: Date;
  model: string;
  mode: string;
  messageCount: number;
  /** Last user message, shortened, for showing what the session was about. */
  preview: string;
  /** Folder name only; the full path is stored as a hash. */
  cwdLabel: string;
  sameWorkspace: boolean;
}

export interface LoadedSession {
  summary: SessionSummary;
  messages: ChatMessage[];
}

export interface SessionStoreOptions {
  /** Database file; `:memory:` for tests. */
  path: string;
  /** Workspace the store is used from; sessions are grouped by its hash. */
  cwd: string;
  now?: () => Date;
}

/** Hash of the absolute workspace path, so the database does not contain directory names. */
export function workspaceHash(cwd: string): string {
  const normalized = resolve(cwd);
  const key = process.platform === 'win32' ? normalized.toLowerCase() : normalized;
  return createHash('sha256').update(key).digest('hex').slice(0, 32);
}

function newSessionId(): string {
  return randomBytes(6).toString('hex');
}

function titleFrom(messages: readonly ChatMessage[]): string | undefined {
  const first = messages
    .find((m) => m.role === 'user')
    ?.content.replace(/\s+/g, ' ')
    .trim();
  if (!first) return undefined;
  return first.length > TITLE_MAX ? `${first.slice(0, TITLE_MAX)}…` : first;
}

interface SessionRow {
  id: string;
  title: string;
  created_at: number;
  updated_at: number;
  model: string;
  mode: string;
  cwd_hash: string;
  cwd_label: string;
  message_count: number;
  last_user: string | null;
}

interface MessageRow {
  role: string;
  content: string;
  tool_calls: string | null;
  tool_call_id: string | null;
  name: string | null;
}

function storageError(err: unknown, what: string): BlackbearError {
  return new BlackbearError(ErrorCode.SessionStoreFailed, `세션 저장소 오류: ${what}`, {
    cause: err,
  });
}

/**
 * Local conversation store (SQLite via `node:sqlite`). It holds conversation
 * content by design (needed to restore sessions), unlike logs; retention is
 * enforced with `purgeOlderThan`, and callers skip the store entirely when the
 * policy disables persistence.
 */
export class SessionStore {
  private constructor(
    private readonly db: DatabaseSync,
    private readonly cwdHash: string,
    private readonly cwdLabel: string,
    private readonly now: () => Date,
  ) {}

  /** Opens (creating if needed) the database and applies migrations. */
  static async open(options: SessionStoreOptions): Promise<SessionStore> {
    let db: DatabaseSync;
    try {
      // Imported lazily so the CLI pays for SQLite only when sessions are used.
      const { DatabaseSync: Database } = await import('node:sqlite');
      const onDisk = options.path !== ':memory:';
      if (onDisk) mkdirSync(dirname(options.path), { recursive: true, mode: 0o700 });
      db = new Database(options.path);
      db.exec('PRAGMA busy_timeout = 2000; PRAGMA foreign_keys = ON;');
      if (onDisk) db.exec('PRAGMA journal_mode = WAL;');
      migrate(db);
      if (onDisk) restrictFiles(options.path);
    } catch (err) {
      if (err instanceof BlackbearError) throw err;
      throw storageError(err, '데이터베이스를 열 수 없습니다');
    }
    return new SessionStore(
      db,
      workspaceHash(options.cwd),
      basename(resolve(options.cwd)) || resolve(options.cwd),
      options.now ?? (() => new Date()),
    );
  }

  create(meta: SessionMeta): string {
    const id = newSessionId();
    const t = this.now().getTime();
    this.db
      .prepare(
        `INSERT INTO sessions (id, title, created_at, updated_at, model, mode, cwd_hash, cwd_label)
         VALUES (?, '', ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, t, t, meta.model, meta.mode, this.cwdHash, this.cwdLabel);
    return id;
  }

  /**
   * Appends messages not yet stored. Between saves the agent only ever appends
   * to history (failed iterations are rolled back before the turn ends), so the
   * stored rows are always a prefix of `messages`.
   */
  sync(id: string, messages: readonly ChatMessage[], meta: SessionMeta): void {
    const stored = this.messageCount(id);
    if (stored > messages.length) {
      throw storageError(null, '저장된 기록이 현재 대화보다 깁니다');
    }
    const insert = this.db.prepare(
      `INSERT INTO messages (session_id, seq, role, content, tool_calls, tool_call_id, name, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const t = this.now().getTime();
    this.transaction(() => {
      for (let seq = stored; seq < messages.length; seq++) {
        const m = messages[seq] as ChatMessage;
        const toolCalls =
          m.role === 'assistant' && m.toolCalls ? JSON.stringify(m.toolCalls) : null;
        const toolCallId = m.role === 'tool' ? m.toolCallId : null;
        const name = m.role === 'tool' ? m.name : null;
        insert.run(id, seq, m.role, m.content, toolCalls, toolCallId, name, t);
      }
      const title = titleFrom(messages) ?? '';
      this.db
        .prepare(
          `UPDATE sessions SET updated_at = ?, model = ?, mode = ?,
             title = CASE WHEN title = '' THEN ? ELSE title END
           WHERE id = ?`,
        )
        .run(t, meta.model, meta.mode, title, id);
    });
  }

  /** Most recent first. `scope: 'workspace'` limits to sessions started in this workspace. */
  list(options: { scope?: 'workspace' | 'all'; limit?: number } = {}): SessionSummary[] {
    const where = options.scope === 'all' ? '' : 'WHERE s.cwd_hash = ?';
    const params: SQLInputValue[] = options.scope === 'all' ? [] : [this.cwdHash];
    const rows = this.db
      .prepare(
        `SELECT s.*, (SELECT COUNT(*) FROM messages m WHERE m.session_id = s.id) AS message_count,
                (SELECT content FROM messages m WHERE m.session_id = s.id AND m.role = 'user'
                 ORDER BY m.seq DESC LIMIT 1) AS last_user
         FROM sessions s ${where} ORDER BY s.updated_at DESC, s.rowid DESC LIMIT ?`,
      )
      .all(...params, options.limit ?? 20) as unknown as SessionRow[];
    return rows.map((r) => this.summary(r));
  }

  /** Resolves a full id or a unique prefix (at least 4 characters). */
  resolveId(idOrPrefix: string): string {
    const needle = idOrPrefix.trim().toLowerCase();
    if (!/^[0-9a-f]{4,12}$/.test(needle)) {
      throw new BlackbearError(
        ErrorCode.SessionNotFound,
        `세션 ID 형식이 올바르지 않습니다: ${idOrPrefix}`,
      );
    }
    const rows = this.db
      .prepare(`SELECT id FROM sessions WHERE id LIKE ? ORDER BY updated_at DESC LIMIT 2`)
      .all(`${needle}%`) as unknown as { id: string }[];
    if (rows.length === 0) {
      throw new BlackbearError(ErrorCode.SessionNotFound, `세션을 찾을 수 없습니다: ${idOrPrefix}`);
    }
    if (rows.length > 1) {
      throw new BlackbearError(
        ErrorCode.SessionNotFound,
        `여러 세션과 일치합니다. ID를 더 길게 입력하세요: ${idOrPrefix}`,
      );
    }
    return (rows[0] as { id: string }).id;
  }

  /** Latest session of this workspace, if any. */
  latest(): string | undefined {
    return this.list({ scope: 'workspace', limit: 1 })[0]?.id;
  }

  load(idOrPrefix: string): LoadedSession {
    const id = this.resolveId(idOrPrefix);
    const row = this.db
      .prepare(
        `SELECT s.*, (SELECT COUNT(*) FROM messages m WHERE m.session_id = s.id) AS message_count,
                (SELECT content FROM messages m WHERE m.session_id = s.id AND m.role = 'user'
                 ORDER BY m.seq DESC LIMIT 1) AS last_user
         FROM sessions s WHERE s.id = ?`,
      )
      .get(id) as unknown as SessionRow;
    const rows = this.db
      .prepare(
        `SELECT role, content, tool_calls, tool_call_id, name FROM messages
         WHERE session_id = ? ORDER BY seq`,
      )
      .all(id) as unknown as MessageRow[];
    return { summary: this.summary(row), messages: rows.map(toMessage) };
  }

  delete(idOrPrefix: string): string {
    const id = this.resolveId(idOrPrefix);
    this.db.prepare('DELETE FROM sessions WHERE id = ?').run(id);
    return id;
  }

  deleteAll(): number {
    return Number(this.db.prepare('DELETE FROM sessions').run().changes);
  }

  /** Retention: removes sessions not updated within `days`. Returns how many were removed. */
  purgeOlderThan(days: number): number {
    const cutoff = this.now().getTime() - days * DAY_MS;
    return Number(this.db.prepare('DELETE FROM sessions WHERE updated_at < ?').run(cutoff).changes);
  }

  /** For `doctor`: SQLite's quick integrity check and the row counts. */
  check(): { ok: boolean; sessions: number; messages: number } {
    const result = this.db.prepare('PRAGMA quick_check').get() as unknown as {
      quick_check?: string;
    };
    const count = (table: 'sessions' | 'messages'): number =>
      Number(
        (this.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as unknown as { n: number }).n,
      );
    return {
      ok: result.quick_check === 'ok',
      sessions: count('sessions'),
      messages: count('messages'),
    };
  }

  close(): void {
    if (this.db.isOpen) this.db.close();
  }

  private messageCount(id: string): number {
    const row = this.db
      .prepare('SELECT COUNT(*) AS n FROM messages WHERE session_id = ?')
      .get(id) as unknown as { n: number };
    return Number(row.n);
  }

  private summary(r: SessionRow): SessionSummary {
    return {
      id: r.id,
      title: r.title || '(제목 없음)',
      createdAt: new Date(Number(r.created_at)),
      updatedAt: new Date(Number(r.updated_at)),
      model: r.model,
      mode: r.mode,
      messageCount: Number(r.message_count),
      preview: shorten(r.last_user ?? '', PREVIEW_MAX),
      cwdLabel: r.cwd_label,
      sameWorkspace: r.cwd_hash === this.cwdHash,
    };
  }

  private transaction(fn: () => void): void {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      fn();
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err instanceof BlackbearError ? err : storageError(err, '기록 실패');
    }
  }
}

function toMessage(r: MessageRow): ChatMessage {
  switch (r.role) {
    case 'user':
    case 'system':
      return { role: r.role, content: r.content };
    case 'assistant':
      return r.tool_calls
        ? {
            role: 'assistant',
            content: r.content,
            toolCalls: JSON.parse(r.tool_calls) as ToolCall[],
          }
        : { role: 'assistant', content: r.content };
    case 'tool':
      return {
        role: 'tool',
        content: r.content,
        toolCallId: r.tool_call_id ?? '',
        name: r.name ?? '',
      };
    default:
      throw storageError(null, `알 수 없는 메시지 역할: ${r.role}`);
  }
}

/**
 * Owner-only permissions on POSIX for the database and its WAL side files.
 * WAL files created later inherit the umask, so callers should also keep the
 * database in a dedicated owner-only directory. Windows relies on the
 * user-profile ACL.
 */
function restrictFiles(path: string): void {
  if (process.platform === 'win32') return;
  for (const p of [path, `${path}-wal`, `${path}-shm`]) {
    if (existsSync(p)) chmodSync(p, 0o600);
  }
}

function migrate(db: DatabaseSync): void {
  const version = Number(
    (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version,
  );
  if (version > SESSION_SCHEMA_VERSION) {
    throw new BlackbearError(
      ErrorCode.SessionStoreFailed,
      `세션 DB가 더 새로운 버전(${version})에서 만들어졌습니다. Blackbear를 업데이트하세요.`,
    );
  }
  if (version < 1) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        model TEXT NOT NULL,
        mode TEXT NOT NULL,
        cwd_hash TEXT NOT NULL,
        cwd_label TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS sessions_cwd_updated ON sessions (cwd_hash, updated_at);
      CREATE TABLE IF NOT EXISTS messages (
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        seq INTEGER NOT NULL,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        tool_calls TEXT,
        tool_call_id TEXT,
        name TEXT,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (session_id, seq)
      );
      PRAGMA user_version = 1;
    `);
  }
}
