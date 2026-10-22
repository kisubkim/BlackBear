// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ADMIN_POLICY_OVERRIDE_ENV,
  AdminPolicySchema,
  HARD_MAX_ITERATIONS,
  UserConfigSchema,
  evaluateToolPermission,
  formatEndpoint,
  isModelAllowed,
  loadAdminPolicy,
  loadUserConfig,
  resolvePolicy,
} from '@blackbear/security';
import { policyFrom } from './helpers.js';

const ADMIN = {
  schemaVersion: 1,
  network: {
    allowedEndpoints: [{ url: 'http://10.0.0.5:8000/v1' }, { url: 'http://10.0.0.6:8000/v1' }],
  },
  models: { allowed: ['qwen-coder', 'llama'] },
  tools: { allowed: ['current_time', 'read_file'] },
  agent: { maxIterations: 10 },
};

describe('policy precedence', () => {
  it('defaults to deny when no admin policy exists', () => {
    const policy = policyFrom(null, {
      restrictions: { allowedEndpoints: ['http://127.0.0.1:8000/v1'] },
    });
    expect(policy.network.allowedEndpoints).toEqual([]);
    expect(policy.tools.allowed).toEqual([]);
    expect(policy.models.allowed).toEqual([]);
    expect(policy.notes.map((n) => n.kind)).toEqual(['admin_absent_default_deny']);
  });

  it('fails closed when the admin policy is invalid', () => {
    const policy = resolvePolicy({
      admin: { source: { status: 'invalid', path: 'a.json' }, policy: null },
      user: { source: { status: 'absent', path: 'u.json' }, config: UserConfigSchema.parse({}) },
    });
    expect(policy.network.allowedEndpoints).toEqual([]);
    expect(policy.notes[0]?.kind).toBe('admin_invalid_fail_closed');
  });

  it('lets the user narrow but never widen the admin allowlist', () => {
    const policy = policyFrom(ADMIN, {
      restrictions: {
        allowedEndpoints: [
          'http://10.0.0.5:8000/v1/chat',
          'http://evil.example:8000/v1',
          'http://10.0.0.6:8000/',
        ],
      },
    });
    expect(policy.network.allowedEndpoints.map(formatEndpoint)).toEqual([
      'http://10.0.0.5:8000/v1/chat',
    ]);
    expect(policy.notes.map((n) => n.kind)).toEqual([
      'user_entry_outside_admin',
      'user_entry_outside_admin',
    ]);
  });

  it('applies admin deny list over admin allow list', () => {
    const policy = policyFrom({
      ...ADMIN,
      network: { ...ADMIN.network, deniedHosts: ['10.0.0.6'] },
    });
    expect(policy.network.allowedEndpoints.map(formatEndpoint)).toEqual([
      'http://10.0.0.5:8000/v1',
    ]);
    expect(policy.notes.map((n) => n.kind)).toEqual(['admin_entry_denied_host']);
  });

  it('lets users only disable tools and lower limits', () => {
    const policy = policyFrom(ADMIN, {
      restrictions: { disabledTools: ['read_file', 'shell'] },
      agent: { maxIterations: 40 },
    });
    expect(policy.tools.allowed).toEqual(['current_time']);
    expect(policy.agent.maxIterations).toBe(10);
    expect(policy.notes.map((n) => n.kind)).toEqual(['user_limit_capped']);
    expect(policyFrom(ADMIN, { agent: { maxIterations: 3 } }).agent.maxIterations).toBe(3);
  });

  it('is deterministic regardless of entry order', () => {
    const reversed = {
      ...ADMIN,
      network: {
        allowedEndpoints: [...ADMIN.network.allowedEndpoints].reverse(),
        deniedHosts: ['b', 'a', 'b'],
      },
      tools: { allowed: ['read_file', 'current_time', 'read_file'] },
      models: { allowed: ['llama', 'qwen-coder'] },
    };
    expect(policyFrom(reversed)).toEqual(
      policyFrom({ ...ADMIN, network: { ...ADMIN.network, deniedHosts: ['a', 'b'] } }),
    );
  });

  it('checks model allowlist; omitted list means any model', () => {
    expect(isModelAllowed('llama', policyFrom(ADMIN))).toBe(true);
    expect(isModelAllowed('gpt-4o', policyFrom(ADMIN))).toBe(false);
    expect(isModelAllowed('anything', policyFrom({ ...ADMIN, models: {} }))).toBe(true);
  });
});

describe('schemas', () => {
  it('refuses to enable shell or untrusted execution from a policy file', () => {
    expect(
      AdminPolicySchema.safeParse({ schemaVersion: 1, execution: { shell: 'enabled' } }).success,
    ).toBe(false);
    expect(
      AdminPolicySchema.safeParse({ schemaVersion: 1, execution: { untrustedTools: 'enabled' } })
        .success,
    ).toBe(false);
  });

  it('rejects unknown keys instead of ignoring them', () => {
    expect(
      AdminPolicySchema.safeParse({ schemaVersion: 1, network: { allowAll: true } }).success,
    ).toBe(false);
    expect(UserConfigSchema.safeParse({ provider: { apiKey: 'sk-123' } }).success).toBe(false);
  });

  it('caps maxIterations at the hard limit', () => {
    expect(
      UserConfigSchema.safeParse({ agent: { maxIterations: HARD_MAX_ITERATIONS + 1 } }).success,
    ).toBe(false);
  });
});

describe('tool permissions', () => {
  const policy = policyFrom({
    ...ADMIN,
    tools: { allowed: ['current_time', 'shell', 'plugin_x'] },
  });

  it('allows only allowlisted builtin tools', () => {
    expect(
      evaluateToolPermission(
        { name: 'current_time', trust: 'builtin', capabilities: ['time.read'] },
        policy,
      ),
    ).toEqual({ allowed: true });
    expect(
      evaluateToolPermission(
        { name: 'read_file', trust: 'builtin', capabilities: ['fs.read'] },
        policy,
      ),
    ).toEqual({
      allowed: false,
      reason: 'not_allowlisted',
    });
  });

  it('never allows shell or untrusted tools, even when allowlisted', () => {
    expect(
      evaluateToolPermission(
        { name: 'shell', trust: 'builtin', capabilities: ['shell.exec'] },
        policy,
      ),
    ).toEqual({
      allowed: false,
      reason: 'shell_disabled',
    });
    expect(
      evaluateToolPermission({ name: 'plugin_x', trust: 'untrusted', capabilities: [] }, policy),
    ).toEqual({
      allowed: false,
      reason: 'untrusted_disabled',
    });
  });
});

describe('loaders', () => {
  const dir = mkdtempSync(join(tmpdir(), 'blackbear-policy-'));
  const write = (name: string, value: unknown): string => {
    const path = join(dir, name);
    writeFileSync(path, typeof value === 'string' ? value : JSON.stringify(value));
    return path;
  };

  it('ignores the override env var when a system policy exists', () => {
    const system = write('system.json', ADMIN);
    const override = write('override.json', {
      schemaVersion: 1,
      network: { allowedEndpoints: [{ url: 'http://x:1/v1' }] },
    });
    const load = loadAdminPolicy({
      systemPath: system,
      env: { [ADMIN_POLICY_OVERRIDE_ENV]: override },
    });
    expect(load.source).toEqual({ status: 'loaded', path: system, override: false });
    expect(load.overrideIgnored).toBe(true);
  });

  it('uses the override only when no system policy exists', () => {
    const override = write('override2.json', ADMIN);
    const load = loadAdminPolicy({
      systemPath: join(dir, 'missing.json'),
      env: { [ADMIN_POLICY_OVERRIDE_ENV]: override },
    });
    expect(load.source.override).toBe(true);
    expect(load.policy?.tools.allowed).toEqual(['current_time', 'read_file']);
  });

  it('reports invalid admin policy without throwing', () => {
    const bad = write('bad.json', '{ not json');
    const load = loadAdminPolicy({ systemPath: bad, env: {} });
    expect(load.source.status).toBe('invalid');
    expect(load.policy).toBeNull();
  });

  it('throws BB_CONFIG_INVALID for an invalid user config without echoing values', () => {
    const path = write('user.json', { provider: { apiKeyEnv: 'sk-live-secret' } });
    expect(() => loadUserConfig(path)).toThrowError(
      expect.objectContaining({ code: 'BB_CONFIG_INVALID' }),
    );
    try {
      loadUserConfig(path);
    } catch (err) {
      expect(String((err as Error).message)).not.toContain('sk-live-secret');
    }
  });

  it('accepts a UTF-8 BOM', () => {
    const path = write(
      'bom.json',
      String.fromCharCode(0xfeff) + `${JSON.stringify({ provider: { model: 'm' } })}`,
    );
    expect(loadUserConfig(path).config.provider.model).toBe('m');
  });
});
