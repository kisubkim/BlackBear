// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createProvider, createSession, loadRuntime } from '@blackbear/engine';
import type { Io } from '@blackbear/engine';
import { createConfigPort } from '../src/config-port.js';

/** A runtime with the given admin policy and user settings, and a session on it. */
async function setup(admin: object, user: object = {}) {
  const home = mkdtempSync(join(tmpdir(), 'bb-config-'));
  const configPath = join(home, 'config.json');
  writeFileSync(configPath, JSON.stringify({ provider: { type: 'mock' }, ...user }));
  const policyPath = join(home, 'policy.json');
  writeFileSync(
    policyPath,
    JSON.stringify({ schemaVersion: 3, modelProfiles: { '*': { maxMode: 'auto' } }, ...admin }),
  );
  const io: Io = {
    stdout: { write: () => true },
    stderr: { write: () => true },
    stdinIsTty: false,
    env: { BLACKBEAR_HOME: home },
    cwd: home,
  };
  const runtime = loadRuntime({ config: configPath, mock: true }, io, {
    systemPolicyPath: policyPath,
  });
  const session = await createSession(runtime, createProvider(runtime, {}), { ephemeral: true });
  const port = createConfigPort(runtime, session.agent);
  return { configPath, runtime, agent: session.agent, port };
}

const saved = (path: string) =>
  JSON.parse(readFileSync(path, 'utf8')) as {
    agent?: Record<string, unknown>;
    session?: Record<string, unknown>;
  };

describe('/config (user settings within the admin policy)', () => {
  it('shows each setting with the admin limit and the value in effect', async () => {
    const { port } = await setup({ agent: { maxIterations: 20 } }, { agent: { maxIterations: 8 } });
    const iterations = port.settings().find((s) => s.key === 'iterations');
    expect(iterations).toMatchObject({ mine: '8회', effective: '8회', values: '1~20 | default' });
    expect(iterations?.admin).toContain('20회까지');
    expect(port.adminRows().map((r) => r.label)).toContain('모델 호출 한도');
    expect(port.adminRows().find((r) => r.label === '승인 규칙')?.value).toContain('읽기');
    expect(port.policyText()).toContain('[에이전트]');
  });

  it('changes the iteration limit at once and saves it, never above the admin limit', async () => {
    const { port, agent, configPath } = await setup(
      { agent: { maxIterations: 20 } },
      { agent: { maxIterations: 8 } },
    );
    expect(agent.maxIterations).toBe(8);
    expect(port.set('iterations', '15')).toContain('15회');
    expect(agent.maxIterations).toBe(15);
    expect(saved(configPath).agent?.['maxIterations']).toBe(15);
    expect(() => port.set('iterations', '30')).toThrow('1~20');
    expect(() => port.set('iterations', 'many')).toThrow();
    expect(agent.maxIterations).toBe(15);
    port.set('iterations', 'default');
    expect(saved(configPath).agent).not.toHaveProperty('maxIterations');
    expect(agent.maxIterations).toBe(20);
    expect(agent.iterationLimit().by).toBe('관리자 정책 agent.maxIterations');
  });

  it('changes the time limit at once and refuses modes the admin does not allow', async () => {
    const { port, agent, configPath } = await setup({ modes: { allowed: ['plan', 'manual'] } });
    port.set('timeout', '15');
    expect(agent.turnTimeoutMs).toBe(15 * 60_000);
    expect(saved(configPath).agent?.['turnTimeoutMs']).toBe(900_000);
    expect(() => port.set('timeout', '0')).toThrow();
    expect(() => port.set('mode', 'auto')).toThrow('관리자 정책이 허용하지 않은 모드');
    expect(port.set('mode', 'plan')).toContain('다음 실행부터');
    expect(saved(configPath).agent?.['mode']).toBe('plan');
    expect(() => port.set('nope', '1')).toThrow('바꿀 수 없는 항목');
  });

  it('keeps the retention period within the admin maximum', async () => {
    const { port, runtime, configPath } = await setup({ session: { maxRetentionDays: 14 } });
    expect(() => port.set('retention', '30')).toThrow('1~14');
    port.set('retention', '7');
    expect(saved(configPath).session?.['retentionDays']).toBe(7);
    expect(runtime.policy.session.retentionDays).toBe(7);
  });
});
