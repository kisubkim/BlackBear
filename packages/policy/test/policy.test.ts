// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ADMIN_POLICY_OVERRIDE_ENV,
  AGENT_MODES,
  HARD_MAX_ITERATIONS,
  UserConfigSchema,
  effectiveMode,
  legacyMode,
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
  schemaVersion: 3,
  network: {
    model: {
      allow: [{ url: 'http://10.0.0.5:8000/v1' }, { url: 'http://10.0.0.6:8000/v1' }],
    },
  },
  modelProfiles: {
    'qwen-coder': { maxMode: 'auto', tools: ['current_time', 'read_file'] },
    llama: { maxMode: 'plan', tools: ['current_time'], maxIterations: 4 },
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
    expect(policy.tools.allowed).toEqual(['ask_user', 'current_time', 'use_skill']);
    expect(policy.agent.maxIterations).toBe(10);
    expect(kinds(policy)).toEqual(['user_limit_capped']);
    // Disabling a tool also removes it from every model profile.
    expect(policy.models.profiles['qwen-coder']?.tools).toEqual([
      'ask_user',
      'current_time',
      'use_skill',
    ]);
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
    const wildcard = policyFrom({ ...ADMIN, modelProfiles: { '*': { maxMode: 'plan' } } });
    expect(isModelAllowed('anything', wildcard)).toBe(true);
    expect(wildcard.models.allowed).toBeNull();
  });

  it('bounds profile tools and iterations by the global policy', () => {
    const p = policyFrom({
      ...ADMIN,
      modelProfiles: { m: { tools: ['current_time', 'shell'], maxIterations: 50 } },
    });
    expect(p.models.profiles['m']).toEqual({
      // No ceiling of its own: only the admin's modes limit it.
      maxMode: 'auto',
      tools: ['ask_user', 'current_time', 'use_skill'],
      // Global limit = the admin's 10: an unset user value does not lower it.
      maxIterations: 10,
    });
    expect(kinds(p)).toEqual(['profile_tool_not_allowed']);
  });

  it('takes the admin iteration limit unless the user sets a lower one', () => {
    const admin20 = { ...ADMIN, agent: { maxIterations: 20 }, modelProfiles: { '*': {} } };
    // The user setting has no default of its own (it used to cap every admin limit at 8).
    expect(policyFrom(admin20).agent).toEqual({
      maxIterations: 20,
      adminMaxIterations: 20,
      askToContinue: true,
      systemPrompt: null,
      subagents: { maxParallel: 3, maxTasks: 6, maxIterations: 20, model: null },
      tasks: { maxParallel: 2 },
    });
    expect(policyFrom(admin20).models.profiles['*']?.maxIterations).toBe(20);
    expect(policyFrom(admin20, { agent: { maxIterations: 5 } }).agent).toEqual({
      maxIterations: 5,
      adminMaxIterations: 20,
      userMaxIterations: 5,
      askToContinue: true,
      systemPrompt: null,
      subagents: { maxParallel: 3, maxTasks: 6, maxIterations: 20, model: null },
      tasks: { maxParallel: 2 },
    });
    // The admin can make the limit a hard stop; without an admin policy nothing asks.
    expect(
      policyFrom({ ...admin20, agent: { maxIterations: 20, askToContinue: false } }).agent
        .askToContinue,
    ).toBe(false);
    expect(policyFrom(null).agent.askToContinue).toBe(false);
    const higher = policyFrom(admin20, { agent: { maxIterations: 30 } });
    expect(higher.agent.maxIterations).toBe(20);
    expect(higher.notes.map((n) => n.detail)).toContain('agent.maxIterations 30 → 20');
    // No admin value: not counted (ADR 0020); the user may still set a limit of their own.
    expect(policyFrom({ ...ADMIN, agent: {} }).agent).toMatchObject({
      maxIterations: null,
      adminMaxIterations: null,
    });
    expect(
      policyFrom({ ...ADMIN, agent: {} }, { agent: { maxIterations: 30 } }).agent,
    ).toMatchObject({ maxIterations: 30, adminMaxIterations: null, userMaxIterations: 30 });
    expect(policyFrom(null).agent.maxIterations).toBeNull();
    // Older policy files with no value convert to no limit, not to the old default of 8.
    expect(
      policyFrom({ schemaVersion: 2, modelProfiles: { '*': {} } }).agent.maxIterations,
    ).toBeNull();
    // A profile limit below the global one still applies to its model.
    const profiled = policyFrom({ ...admin20, modelProfiles: { small: { maxIterations: 6 } } });
    expect(profiled.models.profiles['small']?.maxIterations).toBe(6);
  });

  it('defaults profile tools to every allowed tool', () => {
    const p = policyFrom({ ...ADMIN, modelProfiles: { m: {} } });
    expect(p.models.profiles['m']?.tools).toEqual([
      'ask_user',
      'current_time',
      'read_file',
      'use_skill',
    ]);
  });

  it('turns ask_user on by default; the admin or the user can turn it off (ADR 0019)', () => {
    expect(policyFrom(ADMIN).tools.allowed).toContain('ask_user');
    const off = policyFrom({ ...ADMIN, tools: { ...ADMIN.tools, askUser: false } });
    expect(off.tools.allowed).toEqual(['current_time', 'read_file', 'use_skill']);
    // Listing it does not bring it back while it is off.
    const listed = policyFrom({
      ...ADMIN,
      tools: { allowed: [...ADMIN.tools.allowed, 'ask_user'], askUser: false },
    });
    expect(listed.tools.allowed).not.toContain('ask_user');
    expect(Object.values(listed.models.profiles).some((p) => p.tools.includes('ask_user'))).toBe(
      false,
    );
    const disabled = policyFrom(ADMIN, { restrictions: { disabledTools: ['ask_user'] } });
    expect(disabled.tools.allowed).not.toContain('ask_user');
    // Without an admin policy nothing is on (default deny).
    expect(policyFrom(null).tools.allowed).toEqual([]);
  });

  it('prefers an exact profile over "*"', () => {
    const p = policyFrom({
      ...ADMIN,
      modelProfiles: { '*': { tools: [] }, llama: { tools: ['current_time'] } },
    });
    expect(modelProfileFor('llama', p)?.tools).toEqual(['ask_user', 'current_time', 'use_skill']);
    expect(modelProfileFor('other', p)?.tools).toEqual(['ask_user', 'use_skill']);
  });
});

describe('modes (ADR 0007)', () => {
  const all = ['plan', 'manual', 'auto-edit', 'auto'] as const;

  it('lowers a requested mode to the profile ceiling', () => {
    expect(effectiveMode('auto', all, 'auto')).toBe('auto');
    expect(effectiveMode('auto', all, 'manual')).toBe('manual');
    expect(effectiveMode('manual', all, 'plan')).toBe('plan');
  });

  it('maps the agent and approval modes of older versions', () => {
    expect(legacyMode('ask')).toBe('plan');
    expect(legacyMode('architect')).toBe('plan');
    expect(legacyMode('code')).toBe('auto');
    expect(legacyMode('debug', 'auto-edit')).toBe('auto-edit');
    expect(legacyMode('auto')).toBe('auto');
  });

  it('reads v2 model profiles: the stricter of the role and maxApprovalMode', () => {
    const p = policyFrom({
      schemaVersion: 2,
      modelProfiles: {
        a: { maxMode: 'ask' },
        c: { maxMode: 'code' },
        d: { maxMode: 'debug', maxApprovalMode: 'auto-edit' },
        e: { maxMode: 'architect', maxApprovalMode: 'auto' },
      },
    });
    const max = (id: string) => p.models.profiles[id]?.maxMode;
    expect([max('a'), max('c'), max('d'), max('e')]).toEqual(['plan', 'auto', 'auto-edit', 'plan']);
  });

  it('reads older user files: role and approval mode become one mode', () => {
    const mode = (agent: object) => UserConfigSchema.parse({ agent }).agent.mode;
    expect(mode({})).toBe('manual');
    expect(mode({ mode: 'ask', approvalMode: 'auto' })).toBe('plan');
    expect(mode({ mode: 'code' })).toBe('manual');
    expect(mode({ mode: 'code', approvalMode: 'auto' })).toBe('auto');
    expect(mode({ mode: 'debug', approvalMode: 'auto-edit' })).toBe('auto-edit');
    expect(mode({ approvalMode: 'auto' })).toBe('auto');
    expect(mode({ mode: 'auto' })).toBe('auto');
    expect(UserConfigSchema.safeParse({ agent: { mode: 'turbo' } }).success).toBe(false);
  });
});

describe('tool permissions', () => {
  const policy = policyFrom({
    ...ADMIN,
    tools: { allowed: ['current_time', 'read_file', 'shell', 'plugin_x', 'write_file'] },
    modelProfiles: {
      m: { maxMode: 'auto', tools: ['current_time', 'shell', 'plugin_x', 'write_file'] },
    },
  });
  const profile = policy.models.profiles['m'] as ModelProfile;
  const scope = { profile, mode: 'plan' as const };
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
    [tool({ name: 'write_file', category: 'commit' }), 'mode_not_permitted'],
  ])('denies %o with %s', (subject, reason) => {
    expect(evaluateToolPermission(subject, policy, scope)).toEqual({ allowed: false, reason });
  });

  it('allows commands only when the admin turned execution on, outside Plan', () => {
    const code = { profile: { ...profile, maxMode: 'auto' as const }, mode: 'manual' as const };
    const shell = tool({ name: 'shell', category: 'execute', capabilities: ['shell.exec'] });
    expect(evaluateToolPermission(shell, policy, code)).toEqual({
      allowed: false,
      reason: 'shell_disabled',
    });
    const enabled = policyFrom(
      {
        ...ADMIN,
        tools: { allowed: ['shell'] },
        modelProfiles: { m: { maxMode: 'auto', tools: ['shell'] } },
        execution: { shell: 'enabled', isolation: ['wsl', 'linux'] },
      },
      {},
      'linux',
    );
    const onLinux = enabled;
    expect(evaluateToolPermission(shell, onLinux, code)).toEqual({ allowed: true });
    const plan = { ...code, mode: 'plan' as const };
    expect(evaluateToolPermission(shell, onLinux, plan)).toEqual({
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
      { schemaVersion: 3, tools: { shell: 'enabled' } },
      { schemaVersion: 3, execution: { shell: 'yes' } },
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
    // v3 keeps mode settings in one place: the v2 locations are unknown keys.
    expect(parseAdminPolicy({ schemaVersion: 3, tools: { approval: {} } }).success).toBe(false);
    expect(parseAdminPolicy({ schemaVersion: 3, agent: { modes: ['auto'] } }).success).toBe(false);
    expect(
      parseAdminPolicy({ schemaVersion: 3, modelProfiles: { m: { maxMode: 'code' } } }).success,
    ).toBe(false);
    expect(parseAdminPolicy({ schemaVersion: 4 }).success).toBe(false);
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
      schemaVersion: 3,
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
    expect(load.policy?.modelProfiles).toEqual({ '*': { maxMode: 'plan' } });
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
    expect(parseAdminPolicy(admin)).toMatchObject({ success: true, sourceVersion: 3 });
    expect(UserConfigSchema.safeParse(user).success).toBe(true);
  });

  it('ships an allow-all example that passes and opens every switch', () => {
    const root = new URL('../../../examples/', import.meta.url);
    const raw = JSON.parse(
      readFileSync(new URL('admin-policy.allow-all.example.json', root), 'utf8'),
    );
    const parsed = parseAdminPolicy(raw);
    expect(parsed).toMatchObject({ success: true, sourceVersion: 3 });
    if (!parsed.success) return;
    const policy = parsed.data;
    expect(policy.execution.shell).toBe('enabled');
    expect(policy.execution.isolation).toEqual(['none']);
    // Every mode the schema knows, so the example opens everything.
    expect(policy.modes.allowed).toEqual([...AGENT_MODES]);
    expect(Object.values(policy.modes.approval).every((r) => r === 'allow')).toBe(true);
    expect(policy.modelProfiles['*']?.maxMode).toBe('auto');
    expect(policy.tools.allowed).toEqual(
      expect.arrayContaining(['run_command', 'web_search', 'web_fetch', 'git_commit']),
    );
  });
});
