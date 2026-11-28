// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createProvider, loadRuntime } from '@blackbear/engine';
import type { Io } from '@blackbear/engine';

const OLLAMA = 'http://127.0.0.1:11434/v1';

/** A home with a config naming a server, and a policy folder with or without a policy. */
function setup(options: { policy?: object; personal?: object; model?: string } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'bb-refused-'));
  const policyDir = join(root, 'system');
  const home = join(root, 'home');
  mkdirSync(policyDir, { recursive: true });
  mkdirSync(home, { recursive: true });
  const systemPolicyPath = join(policyDir, 'policy.json');
  if (options.policy) writeFileSync(systemPolicyPath, JSON.stringify(options.policy));
  if (options.personal) {
    writeFileSync(join(home, 'personal-policy.json'), JSON.stringify(options.personal));
  }
  writeFileSync(
    join(home, 'config.json'),
    JSON.stringify({ provider: { baseUrl: OLLAMA, model: options.model ?? 'gemma4:12b' } }),
  );
  const io: Io = {
    stdout: { write: () => true },
    stderr: { write: () => true },
    stdinIsTty: true,
    env: { BLACKBEAR_HOME: home },
    cwd: root,
  };
  return loadRuntime({}, io, { systemPolicyPath, version: '9.9.9' });
}

describe('a refused server at an interactive start', () => {
  it('opens with guidance to personal mode on a PC without any policy (at home)', async () => {
    const rt = setup();
    // Not interactive: still an error, now with the way out.
    expect(() => createProvider(rt)).toThrow('blackbear personal on');
    const s = createProvider(rt, {}, true, true);
    expect(s.noServer).toBe(true);
    expect(s.blocked).toContain(OLLAMA);
    expect(s.blocked).toContain('/personal on');
    await expect(s.provider.listModels()).rejects.toThrow('/personal on');
  });

  it('tells a personal-mode user to add the server, and a company user to ask the admin', () => {
    const personal = setup({
      personal: { schemaVersion: 3, modelProfiles: { '*': { maxMode: 'manual' } } },
    });
    expect(createProvider(personal, {}, true, true).blocked).toContain('/server add');

    const company = setup({
      policy: {
        schemaVersion: 3,
        network: { model: { allow: [{ url: 'http://llm.corp.local:8000/v1' }] } },
        modelProfiles: { '*': { maxMode: 'manual' } },
      },
    });
    const s = createProvider(company, {}, true, true);
    expect(s.blocked).toContain('관리자 정책이 허용한 서버: http://llm.corp.local:8000/v1');
    expect(s.blocked).not.toContain('/personal on');
  });

  it('opens on a model the policy refuses too', () => {
    const rt = setup({
      policy: {
        schemaVersion: 3,
        network: { model: { allow: [{ url: OLLAMA }] } },
        modelProfiles: { 'other-model': { maxMode: 'manual' } },
      },
    });
    expect(createProvider(rt, {}, true, true).blocked).toContain('모델(gemma4:12b)');
  });
});
