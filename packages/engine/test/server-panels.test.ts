// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadRuntime, serve } from '../src/index.js';
import type { Io } from '../src/index.js';
import { MockProvider } from '@blackbear/providers';

/** Lines for the server, sent one by one by the test. */
class Lines implements AsyncIterable<string> {
  private queue: string[] = [];
  private wake: (() => void) | undefined;
  private ended = false;
  send(message: object): void {
    this.queue.push(JSON.stringify(message));
    this.wake?.();
  }
  end(): void {
    this.ended = true;
    this.wake?.();
  }
  async *[Symbol.asyncIterator](): AsyncIterator<string> {
    for (;;) {
      const next = this.queue.shift();
      if (next !== undefined) yield next;
      else if (this.ended) return;
      else await new Promise<void>((r) => (this.wake = r));
    }
  }
}

interface Out {
  id?: number;
  method?: string;
  result?: Record<string, unknown>;
  error?: { code: number; message: string };
}

const SKILL_URL = 'https://skills.example.test/review.md';
const skillMd = '---\nname: code-review\ndescription: 코드 리뷰 순서\n---\n리뷰할 때는 …\n';
const fakeFetch = (async (input: string | URL | Request) => {
  if (String(input) === SKILL_URL) return new Response(skillMd, { status: 200 });
  throw new TypeError('fetch failed');
}) as typeof fetch;

function start(skillSources: string[], slow = false) {
  const home = mkdtempSync(join(tmpdir(), 'bb-panels-'));
  const policyPath = join(home, 'policy.json');
  writeFileSync(
    policyPath,
    JSON.stringify({
      schemaVersion: 3,
      modelProfiles: { '*': { maxMode: 'auto' } },
      skills: { sources: skillSources },
    }),
  );
  const io: Io = {
    stdout: { write: () => true },
    stderr: { write: () => true },
    stdinIsTty: false,
    env: { BLACKBEAR_HOME: home },
    cwd: home,
  };
  const runtime = loadRuntime({ mock: true }, io, {
    systemPolicyPath: policyPath,
  });
  const lines = new Lines();
  const out: Out[] = [];
  const done = serve({
    runtime,
    deps: { fetch: fakeFetch },
    ...(slow
      ? {
          provider: {
            provider: new MockProvider({
              script: [{ text: 'a b c d e f g h i j' }],
              chunkDelayMs: 30,
            }),
            model: 'mock-echo',
            apiKeyMissing: false,
          },
        }
      : {}),
    input: lines,
    write: (l) => out.push(JSON.parse(l) as Out),
  });
  let next = 1;
  const call = async (method: string, params: object = {}): Promise<Out> => {
    const id = next++;
    lines.send({ jsonrpc: '2.0', id, method, params });
    for (let i = 0; i < 400; i++) {
      const found = out.find((m) => m.id === id && m.method === undefined);
      if (found) return found;
      await new Promise((r) => setTimeout(r, 5));
    }
    throw new Error(`no answer to ${method}`);
  };
  /** Sends a request without waiting for its answer. */
  const sendOnly = (method: string, params: object = {}): number => {
    const id = next++;
    lines.send({ jsonrpc: '2.0', id, method, params });
    return id;
  };
  const answer = async (id: number): Promise<Out> => {
    for (let i = 0; i < 400; i++) {
      const found = out.find((m) => m.id === id && m.method === undefined);
      if (found) return found;
      await new Promise((r) => setTimeout(r, 5));
    }
    throw new Error(`no answer to ${id}`);
  };
  return { home, call, lines, done, out, sendOnly, answer };
}

describe('skills and MCP servers from the editor (ADR 0042 stage 3)', () => {
  it('previews a skill from an address, adds it only on a separate request, then removes it', async () => {
    const s = start(['user']);
    const init = await s.call('initialize');
    expect(init.result?.['features']).toContain('panels');
    expect((await s.call('skills')).result?.['skills']).toEqual([]);

    const preview = await s.call('skillPreview', { url: SKILL_URL });
    expect(preview.result).toEqual({
      skills: [{ name: 'code-review', description: '코드 리뷰 순서', files: 1 }],
      conflicts: [],
    });
    // Seeing it puts nothing in place.
    expect(existsSync(join(s.home, 'skills', 'code-review'))).toBe(false);

    const added = await s.call('skillAdd', { url: SKILL_URL });
    expect(added.result?.['added']).toEqual(['code-review']);
    expect(added.result?.['skills']).toEqual([
      { name: 'code-review', source: 'user', description: '코드 리뷰 순서', url: SKILL_URL },
    ]);
    const removed = await s.call('skillRemove', { name: 'code-review' });
    expect(removed.result?.['skills']).toEqual([]);
    s.lines.end();
    await s.done;
  });

  it('refuses skills from an address when the policy leaves out personal skills', async () => {
    const s = start(['admin']);
    await s.call('initialize');
    const refused = await s.call('skillPreview', { url: SKILL_URL });
    expect(refused.error?.message).toContain('skills.sources');
    s.lines.end();
    await s.done;
  });

  it('lists MCP servers (none here) and answers usage only with a settings port', async () => {
    const s = start(['user']);
    await s.call('initialize');
    expect((await s.call('mcp')).result).toEqual({ servers: [] });
    expect((await s.call('usage')).error?.code).toBe(-32601);
    s.lines.end();
    await s.done;
  });

  it('holds a mode change asked for during an answer until it ends (ADR 0043)', async () => {
    const s = start(['user'], true);
    await s.call('initialize');
    const prompt = s.sendOnly('prompt', { text: '길게 답해' });
    await new Promise((r) => setTimeout(r, 60));
    const set = await s.call('setMode', { mode: 'plan' });
    expect(set.result).toMatchObject({ mode: 'manual', pending: { mode: 'plan' } });
    await s.answer(prompt);
    const applied = s.out.find(
      (m) =>
        m.method === 'event' &&
        (m as { params?: { type?: string } }).params?.type === 'changes_applied',
    );
    expect((applied as { params?: object } | undefined)?.params).toMatchObject({ mode: 'plan' });
    expect((await s.call('status')).result).toMatchObject({ mode: 'plan', pending: {} });
    s.lines.end();
    await s.done;
  });
});
