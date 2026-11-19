// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { NO_SERVER_GUIDE, createProvider, createSession, loadRuntime } from '@blackbear/engine';
import type { Io } from '@blackbear/engine';

const SERVER = 'http://llm.example.internal:8000/v1';

/** A policy folder (policy.json, optional config.json) and an empty Blackbear home. */
function setup(options: { defaults?: object; seed?: object | string; user?: object } = {}) {
  const policyDir = mkdtempSync(join(tmpdir(), 'bb-defaults-policy-'));
  const home = join(mkdtempSync(join(tmpdir(), 'bb-defaults-home-')), '.blackbear');
  const systemPath = join(policyDir, 'policy.json');
  writeFileSync(
    systemPath,
    JSON.stringify({
      schemaVersion: 3,
      network: { model: { allow: [{ url: SERVER }] } },
      modelProfiles: { '*': { maxMode: 'manual' } },
      ...(options.defaults ? { defaults: options.defaults } : {}),
    }),
  );
  if (options.seed !== undefined) {
    writeFileSync(
      join(policyDir, 'config.json'),
      typeof options.seed === 'string' ? options.seed : JSON.stringify(options.seed),
    );
  }
  if (options.user) {
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, 'config.json'), JSON.stringify(options.user));
  }
  const io: Io = {
    stdout: { write: () => true },
    stderr: { write: () => true },
    stdinIsTty: false,
    env: { BLACKBEAR_HOME: home },
    cwd: policyDir,
  };
  const load = () => loadRuntime({}, io, { systemPolicyPath: systemPath, version: '9.9.9' });
  return { home, policyDir, load };
}

describe('admin defaults (ADR 0027)', () => {
  it("starts with the policy's server when the user config names none", () => {
    const h = setup({
      defaults: { provider: { server: 'vllm', baseUrl: SERVER, model: 'gpt-oss' } },
    });
    const rt = h.load();
    expect(rt.config.provider).toMatchObject({ server: 'vllm', baseUrl: SERVER, model: 'gpt-oss' });
    expect(rt.notices).toEqual([]);
  });

  it('keeps an allowed server of the user, and replaces one the policy refuses', () => {
    const other = 'http://other.example.internal:9000/v1';
    const ok = setup({
      defaults: { provider: { baseUrl: SERVER, model: 'gpt-oss' } },
      user: { provider: { baseUrl: SERVER, model: 'mine' } },
    });
    expect(ok.load().config.provider).toMatchObject({ baseUrl: SERVER, model: 'mine' });
    const refused = setup({
      defaults: { provider: { baseUrl: SERVER, model: 'gpt-oss' } },
      user: { provider: { baseUrl: other, model: 'old-model' } },
    });
    const rt = refused.load();
    expect(rt.config.provider).toMatchObject({ baseUrl: SERVER, model: 'gpt-oss' });
    expect(rt.notices[0]).toContain('정책이 허용하지 않아');
  });

  it('drops a default server outside the allow list, with a note', () => {
    const h = setup({ defaults: { provider: { baseUrl: 'http://elsewhere.internal/v1' } } });
    const rt = h.load();
    expect(rt.policy.defaultProvider).toBeNull();
    expect(rt.config.provider.baseUrl).toBeUndefined();
    expect(rt.policy.notes.map((n) => n.kind)).toContain('admin_default_not_allowed');
  });

  it("copies the admin's config.json on first run only, and never over the user's", () => {
    const h = setup({ seed: { agent: { mode: 'plan' }, ui: { markdown: false } } });
    const rt = h.load();
    const userPath = join(h.home, 'config.json');
    expect(existsSync(userPath)).toBe(true);
    expect(rt.config.agent.mode).toBe('plan');
    expect(rt.notices[0]).toContain('관리자 기본 설정으로 시작합니다');
    // The person's later changes stay.
    writeFileSync(userPath, JSON.stringify({ agent: { mode: 'manual' } }));
    const again = h.load();
    expect(again.config.agent.mode).toBe('manual');
    expect(again.notices).toEqual([]);
  });

  it('does not copy an invalid config.json, and says so', () => {
    const h = setup({ seed: { agent: { mode: 'flying' } } });
    const rt = h.load();
    expect(existsSync(join(h.home, 'config.json'))).toBe(false);
    expect(rt.notices[0]).toContain('올바르지 않아');
    expect(readFileSync(join(h.policyDir, 'config.json'), 'utf8')).toContain('flying');
  });
  it('starts without any server on the interactive path, and says to add one', async () => {
    const h = setup();
    const rt = h.load();
    expect(() => createProvider(rt)).toThrow('provider.baseUrl');
    const s = createProvider(rt, {}, true, true);
    expect(s.noServer).toBe(true);
    await expect(s.provider.listModels()).rejects.toThrow('/server add');
    const session = await createSession(rt, s);
    const result = await session.agent.runTurn('안녕', new AbortController().signal);
    expect(result.status).toBe('error');
    expect(result.error?.message).toBe(NO_SERVER_GUIDE);
    session.close();
  });
});
