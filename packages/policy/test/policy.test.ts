// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ADMIN_POLICY_OVERRIDE_ENV,
  HARD_MAX_ITERATIONS,
  UserConfigSchema,
  availableModes,
  effectiveMode,
  evaluateToolPermission,
  formatEndpoint,
  isModelAllowed,
  loadAdminPolicy,
  loadUserConfig,
  modelProfileFor,
  parseAdminPolicy,
  resolvePolicy,
} from '@blackbear/policy';
import type { ModelProfile, ToolPermissionSubject } from '@blackbear/policy';
import { policyFrom } from './helpers.js';

const ADMIN = {
  schemaVersion: 2,
  network: {
    model: {
      allow: [{ url: 'http://10.0.0.5:8000/v1' }, { url: 'http://10.0.0.6:8000/v1' }],
    },
  },
  modelProfiles: {
    'qwen-coder': { maxMode: 'code', tools: ['current_time', 'read_file'] },
    llama: { maxMode: 'ask', tools: ['current_time'], maxIterations: 4 },
  },
  tools: { allowed: ['current_time', 'read_file'] },
  agent: { maxIterations: 10 },
};

const kinds = (p: { notes: readonly { kind: string }[] }): string[] => p.notes.map((n) => n.kind);

describe('policy precedence', () => {
  it('defaults to deny when no admin policy exists', () => {
    const policy = policyFrom(null, {
      restrictions: { allowedEndpoints: ['http://127.0.0.1:8000/v1'] },
    });
    expect(policy.network.allowedEndpoints).toEqual([]);
    expect(policy.tools.allowed).toEqual([]);
    expect(policy.models.allowed).toEqual([]);
    expect(isModelAllowed('anything', policy)).toBe(false);
    expect(kinds(policy)).toEqual(['admin_absent_default_deny']);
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
    expect(kinds(policy)).toEqual(['user_entry_outside_admin', 'user_entry_outside_admin']);
  });

  it('applies admin deny list over admin allow list', () => {
    const policy = policyFrom({
      ...ADMIN,
      network: { model: { ...ADMIN.network.model, deny: ['10.0.0.6'] } },
    });
    expect(policy.network.allowedEndpoints.map(formatEndpoint)).toEqual([
      'http://10.0.0.5:8000/v1',
    ]);
    expect(kinds(policy)).toEqual(['admin_entry_denied_host']);
  });

  it('lets users only disable tools and lower limits', () => {
    const policy = policyFrom(ADMIN, {
      restrictions: { disabledTools: ['read_file', 'shell'] },
      agent: { maxIterations: 40 },
    });
    expect(policy.tools.allowed).toEqual(['current_time']);
    expect(policy.agent.maxIterations).toBe(10);
    expect(kinds(policy)).toEqual(['user_limit_capped']);
    // Disabling a tool also removes it from every model profile.
    expect(policy.models.profiles['qwen-coder']?.tools).toEqual(['current_time']);
    expect(policyFrom(ADMIN, { agent: { maxIterations: 3 } }).agent.maxIterations).toBe(3);
  });

  it('is deterministic regardless of entry order', () => {
    const reversed = {
      ...ADMIN,
      network: {
        model: { allow: [...ADMIN.network.model.allow].reverse(), deny: ['b', 'a', 'b'] },
      },
      tools: { allowed: ['read_file', 'current_time', 'read_file'] },
      modelProfiles: {
        llama: ADMIN.modelProfiles.llama,
        'qwen-coder': {
          ...ADMIN.modelProfiles['qwen-coder'],
          tools: ['read_file', 'current_time'],
        },
      },
    };
    expect(policyFrom(reversed)).toEqual(
      policyFrom({ ...ADMIN, network: { model: { ...ADMIN.network.model, deny: ['a', 'b'] } } }),
    );
  });
});

describe('model security profiles', () => {
  const policy = policyFrom(ADMIN);

  it('uses profiles as the model allowlist; "*" admits any model', () => {
    expect(isModelAllowed('llama', policy)).toBe(true);
    expect(isModelAllowed('gpt-4o', policy)).toBe(false);
    expect(policy.models.allowed).toEqual(['llama', 'qwen-coder']);
    const wildcard = policyFrom({ ...ADMIN, modelProfiles: { '*': { maxMode: 'ask' } } });
    expect(isModelAllowed('anything', wildcard)).toBe(true);
    expect(wildcard.models.allowed).toBeNull();
  });

  it('bounds profile tools and iterations by the global policy', () => {
    const p = policyFrom({
      ...ADMIN,
      modelProfiles: { m: { tools: ['current_time', 'shell'], maxIterations: 50 } },
    });
    expect(p.models.profiles['m']).toEqual({
      maxMode: 'ask',
      tools: ['current_time'],
      // Global limit = min(admin 10, user default 8).
      maxIterations: 8,
      // No ceiling of its own: only the admin's approvalModes limit it.
      maxApprovalMode: 'auto',
    });
    expect(kinds(p)).toEqual(['profile_tool_not_allowed']);
  });

  it('defaults profile tools to every allowed tool', () => {
    const p = policyFrom({ ...ADMIN, modelProfiles: { m: {} } });
    expect(p.models.profiles['m']?.tools).toEqual(['current_time', 'read_file']);
  });

  it('prefers an exact profile over "*"', () => {
    const p = policyFrom({
      ...ADMIN,
      modelProfiles: { '*': { tools: [] }, llama: { tools: ['current_time'] } },
    });
    expect(modelProfileFor('llama', p)?.tools).toEqual(['current_time']);
    expect(modelProfileFor('other', p)?.tools).toEqual([]);
  });
});

describe('agent modes', () => {
  const base = { tools: [], maxIterations: 5, maxApprovalMode: 'auto' } as const;
  const code: ModelProfile = { ...base, maxMode: 'code' };
  const ask: ModelProfile = { ...base, maxMode: 'ask' };
  const plan: ModelProfile = { ...base, maxMode: 'plan' };

  it('offers only implemented modes up to the profile ceiling', () => {
    // Debug was folded into Code (ADR 0006 D).
    expect(availableModes(code)).toEqual(['ask', 'plan', 'architect', 'code']);
    expect(availableModes(plan)).toEqual(['ask', 'plan']);
    expect(availableModes(ask)).toEqual(['ask']);
  });

  it('lowers a requested mode to an available one', () => {
    expect(effectiveMode('code', code)).toBe('code');
    expect(effectiveMode('code', plan)).toBe('plan');
    expect(effectiveMode('architect', ask)).toBe('ask');
  });

  it('reads "debug" in older files as "code"', () => {
    const p = policyFrom(
      { ...ADMIN, modelProfiles: { m: { maxMode: 'debug' } } },
      { agent: { mode: 'debug' } },
    );
    expect(p.models.profiles['m']?.maxMode).toBe('code');
    expect(UserConfigSchema.parse({ agent: { mode: 'debug' } }).agent.mode).toBe('code');
  });
});

describe('tool permissions', () => {
  const policy = policyFrom({
    ...ADMIN,
    tools: { allowed: ['current_time', 'read_file', 'shell', 'plugin_x', 'write_file'] },
    modelProfiles: {
      m: { maxMode: 'code', tools: ['current_time', 'shell', 'plugin_x', 'write_file'] },
    },
  });
  const profile = policy.models.profiles['m'] as ModelProfile;
  const scope = { profile, mode: 'ask' as const };
  const tool = (over: Partial<ToolPermissionSubject>): ToolPermissionSubject => ({
    name: 'current_time',
    trust: 'builtin',
    category: 'read',
    capabilities: ['time.read'],
    ...over,
  });

  it('allows an allowlisted builtin tool permitted by profile and mode', () => {
    expect(evaluateToolPermission(tool({}), policy, scope)).toEqual({ allowed: true });
  });

  it.each([
    [tool({ name: 'shell', category: 'execute', capabilities: ['shell.exec'] }), 'shell_disabled'],
    [tool({ name: 'plugin_x', trust: 'untrusted' }), 'untrusted_disabled'],
    [tool({ name: 'not_listed' }), 'not_allowlisted'],
    [tool({ name: 'read_file', capabilities: ['fs.read'] }), 'model_not_permitted'],
    [tool({ name: 'write_file', category: 'write' }), 'mode_not_permitted'],
  ])('denies %o with %s', (subject, reason) => {
    expect(evaluateToolPermission(subject, policy, scope)).toEqual({ allowed: false, reason });
  });

  it('allows commands only when the admin turned execution on, in Code mode', () => {
    const code = { profile: { ...profile, maxMode: 'code' as const }, mode: 'code' as const };
    const shell = tool({ name: 'shell', category: 'execute', capabilities: ['shell.exec'] });
    expect(evaluateToolPermission(shell, policy, code)).toEqual({
      allowed: false,
      reason: 'shell_disabled',
    });
    const enabled = policyFrom(
      {
        ...ADMIN,
        tools: { allowed: ['shell'] },
        modelProfiles: { m: { maxMode: 'code', tools: ['shell'] } },
        execution: { shell: 'enabled', isolation: ['wsl', 'linux'] },
      },
      {},
      'linux',
    );
    const onLinux = enabled;
    expect(evaluateToolPermission(shell, onLinux, code)).toEqual({ allowed: true });
    const architect = { ...code, mode: 'architect' as const };
    expect(evaluateToolPermission(shell, onLinux, architect)).toEqual({
      allowed: false,
      reason: 'mode_not_permitted',
    });
  });
});

describe('session policy', () => {
  it('caps user retention by the admin maximum and honors admin opt-out', () => {
    const p = policyFrom(
      { ...ADMIN, session: { maxRetentionDays: 7 } },
      { session: { retentionDays: 90 } },
    );
    expect(p.session).toEqual({ persistence: true, retentionDays: 7, maxRetentionDays: 7 });
    expect(kinds(p)).toEqual(['user_limit_capped']);
    expect(policyFrom({ ...ADMIN, session: { persistence: false } }).session.persistence).toBe(
      false,
    );
  });

  it('lets the user disable persistence but not enable it against the admin', () => {
    expect(policyFrom(ADMIN, { session: { enabled: false } }).session.persistence).toBe(false);
    expect(
      policyFrom({ ...ADMIN, session: { persistence: false } }, { session: { enabled: true } })
        .session.persistence,
    ).toBe(false);
  });

  it('keeps local sessions under default deny with the default retention', () => {
    expect(policyFrom(null).session).toEqual({
      persistence: true,
      retentionDays: 30,
      maxRetentionDays: 30,
    });
  });
});

describe('schemas', () => {
  it('refuses to enable shell or untrusted execution from a policy file', () => {
    for (const raw of [
      { schemaVersion: 1, execution: { shell: 'enabled' } },
      { schemaVersion: 1, execution: { untrustedTools: 'enabled' } },
      { schemaVersion: 2, tools: { shell: 'enabled' } },
      { schemaVersion: 2, tools: { untrusted: 'enabled' } },
      { schemaVersion: 2, execution: { shell: 'yes' } },
      { schemaVersion: 2, execution: { isolation: ['host'] } },
    ]) {
      expect(parseAdminPolicy(raw).success).toBe(false);
    }
  });

  it('rejects unknown keys and unknown versions', () => {
    expect(parseAdminPolicy({ schemaVersion: 1, network: { allowAll: true } }).success).toBe(false);
    // Keys of later phases are rejected until their enforcement exists.
    expect(parseAdminPolicy({ schemaVersion: 2, logging: { maxRetentionDays: 9 } }).success).toBe(
      false,
    );
    expect(
      parseAdminPolicy({ schemaVersion: 2, tools: { approval: { network: 'allow' } } }).success,
    ).toBe(false);
    expect(parseAdminPolicy({ schemaVersion: 3 }).success).toBe(false);
    expect(parseAdminPolicy({}).success).toBe(false);
    expect(UserConfigSchema.safeParse({ provider: { apiKey: 'sk-123' } }).success).toBe(false);
  });

  it('caps maxIterations at the hard limit', () => {
    expect(
      UserConfigSchema.safeParse({ agent: { maxIterations: HARD_MAX_ITERATIONS + 1 } }).success,
    ).toBe(false);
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
    expect(load.source).toEqual({
      status: 'loaded',
      path: system,
      override: false,
      schemaVersion: 2,
    });
    expect(load.overrideIgnored).toBe(true);
  });

  it('uses the override only when no system policy exists, and converts v1', () => {
    const override = write('override2.json', {
      schemaVersion: 1,
      tools: { allowed: ['current_time', 'read_file'] },
    });
    const load = loadAdminPolicy({
      systemPath: join(dir, 'missing.json'),
      env: { [ADMIN_POLICY_OVERRIDE_ENV]: override },
    });
    expect(load.source).toMatchObject({ override: true, schemaVersion: 1 });
    expect(load.policy?.tools.allowed).toEqual(['current_time', 'read_file']);
    expect(load.policy?.modelProfiles).toEqual({ '*': { maxMode: 'ask' } });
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

describe('examples', () => {
  it('ships example files that pass the current schemas', () => {
    const root = new URL('../../../examples/', import.meta.url);
    const admin = JSON.parse(readFileSync(new URL('admin-policy.example.json', root), 'utf8'));
    const user = JSON.parse(readFileSync(new URL('config.example.json', root), 'utf8'));
    expect(parseAdminPolicy(admin)).toMatchObject({ success: true, sourceVersion: 2 });
    expect(UserConfigSchema.safeParse(user).success).toBe(true);
  });
});
