// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  PERSONAL_BLOCK_FILE,
  SIGNING_FILE,
  UserConfigSchema,
  addPersonalEndpoint,
  createPersonalPolicy,
  disablePersonalPolicy,
  loadAdminPolicy,
  parseAdminPolicy,
  personalModeBlocked,
  resolvePolicy,
  restorePersonalPolicy,
  setPersonalUpdates,
} from '@blackbear/policy';

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'bb-personal-'));
  const systemDir = join(root, 'system');
  mkdirSync(systemDir);
  const systemPath = join(systemDir, 'policy.json');
  const personalPath = join(root, 'home', 'personal-policy.json');
  const load = (env: Record<string, string> = {}) =>
    loadAdminPolicy({ systemPath, personalPath, env });
  return { systemDir, systemPath, personalPath, load };
}

const user = { status: 'absent' as const, path: 'config.json' };

describe('personal mode (ADR 0033)', () => {
  it('starts from a valid, safe policy: no shell, commits asked, no server yet', () => {
    const h = setup();
    expect(createPersonalPolicy(h.personalPath)).toBe('created');
    expect(createPersonalPolicy(h.personalPath)).toBe('exists');
    const parsed = parseAdminPolicy(JSON.parse(readFileSync(h.personalPath, 'utf8')));
    expect(parsed.success).toBe(true);
    const load = h.load();
    expect(load.source).toMatchObject({ status: 'loaded', path: h.personalPath, personal: true });
    expect(load.trust?.level).toBe('unmanaged');
    const policy = resolvePolicy({
      admin: load,
      user: { source: user, config: UserConfigSchema.parse({}) },
    });
    expect(policy.execution.shell).toBe('disabled');
    expect(policy.approval.commit).toBe('ask');
    expect(policy.network.allowedEndpoints).toEqual([]);
    expect(policy.tools.allowed).toContain('edit_file');
    expect(policy.tools.allowed).not.toContain('run_command');
  });

  it('is never used where a company policy is or is being set up', () => {
    const h = setup();
    createPersonalPolicy(h.personalPath);
    expect(personalModeBlocked(h.systemPath)).toBeNull();
    writeFileSync(join(h.systemDir, PERSONAL_BLOCK_FILE), '');
    expect(personalModeBlocked(h.systemPath)).toContain('막았습니다');
    expect(h.load().source.status).toBe('absent');

    const keys = setup();
    createPersonalPolicy(keys.personalPath);
    writeFileSync(join(keys.systemDir, SIGNING_FILE), '{}');
    expect(keys.load().source).toMatchObject({ status: 'absent', path: keys.systemPath });

    const company = setup();
    createPersonalPolicy(company.personalPath);
    writeFileSync(company.systemPath, JSON.stringify({ schemaVersion: 3 }));
    expect(company.load().source).toMatchObject({ status: 'loaded', path: company.systemPath });
    expect(company.load().source.personal).toBeUndefined();

    // The developer override comes first too.
    const dev = setup();
    createPersonalPolicy(dev.personalPath);
    const devPolicy = join(dev.systemDir, '..', 'dev.json');
    writeFileSync(devPolicy, JSON.stringify({ schemaVersion: 3 }));
    expect(dev.load({ BLACKBEAR_ADMIN_POLICY: devPolicy }).source.override).toBe(true);
  });

  it('turns off and back on with the same policy', () => {
    const h = setup();
    createPersonalPolicy(h.personalPath);
    addPersonalEndpoint(h.personalPath, 'http://127.0.0.1:11434/v1');
    expect(disablePersonalPolicy(h.personalPath)).toBe(`${h.personalPath}.off`);
    expect(h.load().source.status).toBe('absent');
    expect(restorePersonalPolicy(h.personalPath)).toBe(true);
    expect(readFileSync(h.personalPath, 'utf8')).toContain('127.0.0.1:11434');
  });

  it('takes the servers the person adds, once each', () => {
    const h = setup();
    createPersonalPolicy(h.personalPath);
    addPersonalEndpoint(h.personalPath, 'http://127.0.0.1:11434/v1');
    addPersonalEndpoint(h.personalPath, 'http://127.0.0.1:11434/v1');
    const policy = resolvePolicy({
      admin: h.load(),
      user: { source: user, config: UserConfigSchema.parse({}) },
    });
    expect(policy.network.allowedEndpoints).toHaveLength(1);
  });

  it('sets update checks, and refuses automatic installs without the mirror keys', () => {
    const h = setup();
    createPersonalPolicy(h.personalPath);
    setPersonalUpdates(h.personalPath, { mode: 'notify', source: 'https://files.example/bb' });
    const policy = resolvePolicy({
      admin: h.load(),
      user: { source: user, config: UserConfigSchema.parse({}) },
    });
    expect(policy.updates).toMatchObject({ mode: 'notify', source: 'https://files.example/bb' });
    expect(() => setPersonalUpdates(h.personalPath, { mode: 'auto' })).toThrow('공개 키');
    // The refused change left the file as it was.
    expect(JSON.parse(readFileSync(h.personalPath, 'utf8')).updates.mode).toBe('notify');
    expect(existsSync(`${h.personalPath}.off`)).toBe(false);
  });
});
