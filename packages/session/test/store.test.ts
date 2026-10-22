// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { SessionStore, workspaceHash } from '@blackbear/session';
import type { ChatMessage } from '@blackbear/providers';

const META = { model: 'qwen', mode: 'ask' };
const open: SessionStore[] = [];

async function store(
  path = ':memory:',
  cwd = '/work/alpha',
  now = () => new Date(),
): Promise<SessionStore> {
  const s = await SessionStore.open({ path, cwd, now });
  open.push(s);
  return s;
}

afterEach(() => {
  for (const s of open.splice(0)) s.close();
});

const history: ChatMessage[] = [
  { role: 'user', content: '파일 구조를   설명해줘\n자세히' },
  {
    role: 'assistant',
    content: '',
    toolCalls: [{ id: 'c1', name: 'read_file', arguments: '{"path":"a.ts"}' }],
  },
  { role: 'tool', toolCallId: 'c1', name: 'read_file', content: 'export const a = 1;' },
  { role: 'assistant', content: 'a.ts는 상수 하나를 내보냅니다.' },
];

describe('SessionStore', () => {
  it('round-trips every message kind, including tool calls', async () => {
    const s = await store();
    const id = s.create(META);
    s.sync(id, history, META);
    const loaded = s.load(id);
    expect(loaded.messages).toEqual(history);
    expect(loaded.summary).toMatchObject({
      id,
      title: '파일 구조를 설명해줘 자세히',
      messageCount: 4,
      model: 'qwen',
      mode: 'ask',
      cwdLabel: 'alpha',
      sameWorkspace: true,
    });
  });

  it('appends only new messages on later syncs', async () => {
    const s = await store();
    const id = s.create(META);
    s.sync(id, history.slice(0, 1), META);
    s.sync(id, history, { model: 'llama', mode: 'ask' });
    s.sync(id, history, { model: 'llama', mode: 'ask' }); // idempotent
    expect(s.load(id).messages).toEqual(history);
    expect(s.load(id).summary.model).toBe('llama');
  });

  it('refuses a history shorter than what is stored', async () => {
    const s = await store();
    const id = s.create(META);
    s.sync(id, history, META);
    expect(() => s.sync(id, history.slice(0, 2), META)).toThrowError(
      expect.objectContaining({ code: 'BB_SESSION_STORE_FAILED' }),
    );
  });

  it('lists by workspace, most recent first, and resolves id prefixes', async () => {
    let t = Date.parse('2026-10-01T00:00:00Z');
    const path = join(mkdtempSync(join(tmpdir(), 'bb-ses-')), 'sessions.db');
    const alpha = await store(path, '/work/alpha', () => new Date((t += 1000)));
    const a1 = alpha.create(META);
    const a2 = alpha.create(META);
    const beta = await store(path, '/work/beta', () => new Date((t += 1000)));
    const b1 = beta.create(META);

    expect(alpha.list().map((x) => x.id)).toEqual([a2, a1]);
    expect(alpha.list({ scope: 'all' }).map((x) => x.id)).toEqual([b1, a2, a1]);
    expect(alpha.list({ scope: 'all' })[0]?.sameWorkspace).toBe(false);
    expect(alpha.latest()).toBe(a2);
    expect(alpha.resolveId(a1.slice(0, 8))).toBe(a1);
    expect(() => alpha.resolveId('zz')).toThrowError(
      expect.objectContaining({ code: 'BB_SESSION_NOT_FOUND' }),
    );
    expect(() => alpha.resolveId('ffffffff')).toThrowError(
      expect.objectContaining({ code: 'BB_SESSION_NOT_FOUND' }),
    );
  });

  it('deletes sessions with their messages', async () => {
    const s = await store();
    const id = s.create(META);
    s.sync(id, history, META);
    expect(s.delete(id.slice(0, 6))).toBe(id);
    expect(s.list()).toEqual([]);
    s.create(META);
    s.create(META);
    expect(s.deleteAll()).toBe(2);
  });

  it('purges sessions older than the retention period', async () => {
    let now = Date.parse('2026-10-01T00:00:00Z');
    const s = await store(':memory:', '/w', () => new Date(now));
    const old = s.create(META);
    now += 10 * 24 * 3600 * 1000;
    const fresh = s.create(META);
    now += 25 * 24 * 3600 * 1000; // old: 35 days, fresh: 25 days
    expect(s.purgeOlderThan(30)).toBe(1);
    expect(s.list().map((x) => x.id)).toEqual([fresh]);
    expect(() => s.load(old)).toThrow();
  });

  it('survives closing and reopening the database file', async () => {
    const path = join(mkdtempSync(join(tmpdir(), 'bb-ses-')), 'nested', 'sessions.db');
    const first = await store(path);
    const id = first.create(META);
    first.sync(id, history, META);
    first.close();
    const second = await store(path);
    expect(second.load(id).messages).toEqual(history);
  });

  it('stores a hash instead of the workspace path', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'bb-ses-'));
    const path = join(dir, 'sessions.db');
    const s = await store(path, '/very/secret-project/alpha');
    s.create(META);
    s.close();
    const bytes = readFileSync(path).toString('latin1');
    expect(bytes).not.toContain('secret-project');
    expect(workspaceHash('/very/secret-project/alpha')).toMatch(/^[0-9a-f]{32}$/);
  });
});
