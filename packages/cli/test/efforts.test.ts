// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ConnectionManager } from '../src/connections.js';
import { loadRuntime } from '@blackbear/engine';
import type { GlobalOptions } from '../src/args.js';
import type { Io } from '@blackbear/engine';

function runtimeWith(config: unknown) {
  const home = mkdtempSync(join(tmpdir(), 'bb-efforts-'));
  const path = join(home, 'config.json');
  writeFileSync(path, JSON.stringify(config));
  const io: Io = {
    stdout: { write: () => undefined },
    stderr: { write: () => undefined },
    stdinIsTty: false,
    env: { BLACKBEAR_HOME: home },
    cwd: home,
  };
  const options: GlobalOptions = {
    config: path,
    mock: true,
    json: false,
    continueLatest: false,
    ephemeral: true,
    all: false,
    yes: false,
  };
  return { path, runtime: loadRuntime(options, io, { systemPolicyPath: join(home, 'none.json') }) };
}

const DEEPSEEK = 'deepseek-ai/DeepSeek-V4.1-Flash-1017';

describe('effort levels per connection and model', () => {
  it('uses the saved setting, then the preset, then the common levels, and saves edits', () => {
    const { path, runtime } = runtimeWith({
      provider: { type: 'mock', connection: 'lab' },
      connections: {
        lab: {
          server: 'vllm',
          baseUrl: 'http://10.0.0.5:8000/v1',
          efforts: { 'my-model': { levels: ['none', 'high'], numbers: false } },
        },
      },
    });
    const manager = new ConnectionManager(runtime, null);
    expect(manager.effortView('my-model')).toMatchObject({
      connection: 'lab',
      source: 'connection',
      spec: { levels: ['none', 'high'], numbers: false },
    });
    expect(manager.effortView(DEEPSEEK)).toMatchObject({
      source: 'preset',
      spec: { numbers: true },
    });
    expect(manager.effortView('Qwen/Qwen2.5-1.5B-Instruct')).toMatchObject({
      source: 'default',
      spec: { levels: ['low', 'medium', 'high'] },
    });

    // Saving for DeepSeek keeps the preset's note; null goes back to the preset.
    const saved = manager.setEfforts(DEEPSEEK, { levels: ['none', 'max'], numbers: true });
    expect(saved.source).toBe('connection');
    expect(saved.spec.note).toContain('vLLM');
    const file = JSON.parse(readFileSync(path, 'utf8')) as {
      connections: { lab: { efforts: Record<string, unknown> } };
    };
    expect(file.connections.lab.efforts[DEEPSEEK]).toEqual({
      levels: ['none', 'max'],
      numbers: true,
    });
    expect(manager.setEfforts(DEEPSEEK, null).source).toBe('preset');
  });

  it('cannot save without a saved connection', () => {
    const { runtime } = runtimeWith({ provider: { type: 'mock' } });
    const manager = new ConnectionManager(runtime, null);
    expect(manager.effortView('gemma4:12b')).toMatchObject({ connection: null, source: 'preset' });
    expect(() => manager.setEfforts('gemma4:12b', { levels: ['none'], numbers: false })).toThrow(
      '저장된 연결이 아니라',
    );
  });
});
