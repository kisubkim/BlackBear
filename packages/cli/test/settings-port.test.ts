// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Io } from '@blackbear/engine';
import { main } from '../src/main.js';
import { editorNote } from '../src/settings-port.js';

/** Lines for `serve --stdio`, sent one by one by the test. */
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
  error?: { code: number; message: string; data?: { code?: string; hint?: string } };
}

const VLLM = 'http://10.0.0.5:8000';
const OLLAMA = 'http://127.0.0.1:11434';
const MODELS: Record<string, { id: string; owned_by?: string }[]> = {
  [VLLM]: [{ id: 'qwen-coder', owned_by: 'vllm' }],
  [OLLAMA]: [{ id: 'gemma4:12b', owned_by: 'library' }],
};
const fakeFetch = (async (input: string | URL | Request) => {
  const url = new URL(String(input));
  const models = MODELS[url.origin];
  if (!models) throw new TypeError('fetch failed');
  if (url.pathname.endsWith('/models')) {
    return new Response(JSON.stringify({ object: 'list', data: models }), { status: 200 });
  }
  return new Response(
    JSON.stringify({ choices: [{ message: { content: 'p' }, finish_reason: 'length' }] }),
    { status: 200 },
  );
}) as typeof fetch;

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'bb-settings-'));
});

/** Starts `serve --stdio` with an empty user config; `policy` null = a PC without any policy. */
function start(policy: object | null) {
  const out: Out[] = [];
  const policyPath = join(home, 'policy.json');
  if (policy) writeFileSync(policyPath, JSON.stringify(policy));
  const io: Io = {
    stdout: {
      write: (t: string) => {
        for (const line of t.split('\n')) if (line.trim()) out.push(JSON.parse(line) as Out);
        return true;
      },
    },
    stderr: { write: () => true },
    stdinIsTty: false,
    env: { BLACKBEAR_HOME: home },
    cwd: home,
  };
  const lines = new Lines();
  const config = join(home, 'config.json');
  const done = main(['-c', config, '--ephemeral', 'serve', '--stdio'], io, {
    systemPolicyPath: policyPath,
    fetch: fakeFetch,
    serveInput: lines,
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
    throw new Error(`no answer to ${method}: ${JSON.stringify(out)}`);
  };
  return { call, lines, done, config };
}

describe('servers and models from the editor (ADR 0042)', () => {
  it('words the add notes for the editor', () => {
    expect(editorNote('다른 모델 2개는 /model 로 고를 수 있습니다')).toBe(
      '다른 모델 2개는 "서버·모델 바꾸기"에서 고를 수 있습니다',
    );
    expect(
      editorNote(
        'context 길이를 서버가 알려 주지 않아 문자 수 기준으로 계산합니다. 정확히 하려면 /server add 입력 창의 context 토큰 수(한 줄이면 context=<토큰 수>)를 넣어 다시 등록하세요',
      ),
    ).toContain('터미널에서 /server add');
  });

  it('adds servers, picks models across them and keeps the current one', async () => {
    const s = start({
      schemaVersion: 2,
      network: { model: { allow: [{ url: `${VLLM}/v1` }, { url: `${OLLAMA}/v1` }] } },
      modelProfiles: { '*': { maxMode: 'code' } },
    });
    const init = await s.call('initialize');
    expect(init.result?.['features']).toContain('settings');
    expect(init.result?.['model']).toBe('(서버 없음)');

    const added = await s.call('addServer', { url: VLLM, name: 'gpu' });
    expect(added.result).toMatchObject({ name: 'gpu', model: 'qwen-coder' });
    expect(String(added.result?.['notes'])).toContain('vllm');
    await s.call('addServer', { url: OLLAMA, name: 'local' });

    const models = await s.call('models');
    expect(models.result?.['models']).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'qwen-coder', connection: 'gpu', allowed: true }),
        expect.objectContaining({ id: 'gemma4:12b', connection: 'local', current: true }),
      ]),
    );
    const picked = await s.call('setModel', { model: 'qwen-coder', connection: 'gpu' });
    expect(picked.result).toMatchObject({ model: 'qwen-coder' });
    const servers = await s.call('servers');
    expect(servers.result?.['servers']).toEqual([
      expect.objectContaining({ name: 'gpu', current: true }),
      expect.objectContaining({ name: 'local', current: false }),
    ]);
    // The current server stays; another one can go.
    const refused = await s.call('removeServer', { name: 'gpu' });
    expect(refused.error?.message).toContain('지금 쓰는 서버');
    const removed = await s.call('removeServer', { name: 'local' });
    expect(removed.result?.['servers']).toEqual([expect.objectContaining({ name: 'gpu' })]);
    // Saved as the default for the next start, as /server and /model do.
    const saved = JSON.parse(readFileSync(s.config, 'utf8')) as {
      provider: Record<string, unknown>;
    };
    expect(saved.provider).toMatchObject({ connection: 'gpu', model: 'qwen-coder' });
    s.lines.end();
    expect(await s.done).toBe(0);
  });

  it('shows and changes my settings within the admin policy, and shows the policy (stage 2)', async () => {
    const s = start({
      schemaVersion: 2,
      network: { model: { allow: [{ url: `${VLLM}/v1` }] } },
      modelProfiles: { '*': { maxMode: 'code' } },
      agent: { maxIterations: 30 },
    });
    const init = await s.call('initialize');
    expect(init.result?.['features']).toContain('settings');
    const view = await s.call('config');
    const keys = (view.result?.['settings'] as { key: string }[]).map((x) => x.key);
    expect(keys).toEqual(expect.arrayContaining(['iterations', 'timeout', 'mode', 'retention']));
    expect(view.result?.['paths']).toMatchObject({ user: s.config });

    const set = await s.call('setConfig', { key: 'iterations', value: '12' });
    expect(String(set.result?.['message'])).toContain('12회');
    const iterations = (set.result?.['settings'] as { key: string; mine: string }[]).find(
      (x) => x.key === 'iterations',
    );
    expect(iterations?.mine).toBe('12회');
    // Never wider than the admin policy.
    const wide = await s.call('setConfig', { key: 'iterations', value: '99' });
    expect(wide.error?.code).toBe(-32000);
    const saved = JSON.parse(readFileSync(s.config, 'utf8')) as { agent: Record<string, unknown> };
    expect(saved.agent['maxIterations']).toBe(12);

    // Usage (stage 3): the terminal's /status rows.
    const usage = await s.call('usage');
    const labels = (usage.result?.['rows'] as { label: string }[]).map((r) => r.label);
    expect(labels).toEqual(expect.arrayContaining(['모델', '서버', 'context', '관리자 정책']));

    const policy = await s.call('policy');
    expect(String(policy.result?.['text'])).toContain('10.0.0.5');
    expect(Array.isArray(policy.result?.['adminRows'])).toBe(true);
    s.lines.end();
    expect(await s.done).toBe(0);
  });

  it('refuses a server the policy does not allow, and points a PC without policy to personal mode', async () => {
    const company = start({
      schemaVersion: 2,
      network: { model: { allow: [{ url: `${VLLM}/v1` }] } },
      modelProfiles: { '*': { maxMode: 'code' } },
    });
    await company.call('initialize');
    const denied = await company.call('addServer', { url: OLLAMA });
    expect(denied.error?.data).toMatchObject({ code: 'BB_POLICY_ENDPOINT_DENIED' });
    expect(denied.error?.data?.hint).toBeUndefined();
    company.lines.end();
    await company.done;

    home = mkdtempSync(join(tmpdir(), 'bb-settings-'));
    const bare = start(null);
    await bare.call('initialize');
    const none = await bare.call('addServer', { url: OLLAMA });
    expect(none.error?.data?.code).toBe('BB_POLICY_ENDPOINT_DENIED');
    expect(none.error?.data?.hint).toContain('blackbear personal on');
    bare.lines.end();
    await bare.done;
  });
});
