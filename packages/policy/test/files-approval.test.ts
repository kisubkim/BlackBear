// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { describe, expect, it, vi } from 'vitest';
import {
  ApprovalEngine,
  BUILTIN_SENSITIVE_PATTERNS,
  NON_INTERACTIVE_APPROVALS,
  SensitivePathMatcher,
  effectiveApprovalMode,
  selectableApprovalModes,
} from '@blackbear/policy';
import type { ApprovalMode, ApprovalPort, ApprovalRule } from '@blackbear/policy';
import { policyFrom } from './helpers.js';

const ADMIN = {
  schemaVersion: 2,
  modelProfiles: { '*': { maxMode: 'ask' } },
  tools: { allowed: ['read_file'] },
};

describe('sensitive file matcher', () => {
  const matcher = new SensitivePathMatcher([...BUILTIN_SENSITIVE_PATTERNS, '/config/prod.json']);

  it('matches built-in patterns at any depth', () => {
    expect(matcher.match('.env')).toBe('.env');
    expect(matcher.match('apps/web/.env.local')).toBe('.env.*');
    expect(matcher.match('deploy/server.pem')).toBe('*.pem');
    expect(matcher.match('home/.ssh/id_ed25519')).not.toBeNull();
    expect(matcher.match('.git/config')).toBe('.git/**');
    expect(matcher.match('src/index.ts')).toBeNull();
    expect(matcher.match('docs/environment.md')).toBeNull();
  });

  it('ignores case and separators, so .ENV or backslashes do not get around it', () => {
    expect(matcher.match('.ENV')).toBe('.env');
    expect(matcher.match('Keys\\Server.PEM')).toBe('*.pem');
    expect(matcher.match('./.Ssh/known_hosts')).not.toBeNull();
  });

  it('treats a matching directory and everything below it as sensitive', () => {
    expect(matcher.match('.ssh')).toBe('.ssh/**');
    expect(matcher.match('x.pem/inner.txt')).toBe('*.pem');
  });

  it('anchors patterns with a leading slash to the workspace root', () => {
    expect(matcher.match('config/prod.json')).toBe('/config/prod.json');
    expect(matcher.match('pkg/config/prod.json')).toBeNull();
  });
});

describe('file policy resolution', () => {
  it('always contains the built-in list; admin and user can only add', () => {
    const policy = policyFrom(
      { ...ADMIN, files: { deny: ['**/*.sqlite', '../escape'] } },
      { restrictions: { deniedFiles: ['secrets/**', '   '] } },
    );
    expect(policy.files.deny.slice(0, BUILTIN_SENSITIVE_PATTERNS.length)).toEqual(
      BUILTIN_SENSITIVE_PATTERNS,
    );
    expect(policy.files.deny).toContain('**/*.sqlite');
    expect(policy.files.deny).toContain('secrets/**');
    expect(policy.files.deny).not.toContain('../escape');
    expect(policy.notes.some((n) => n.kind === 'admin_entry_invalid')).toBe(true);
  });

  it('keeps the built-in list under default deny', () => {
    const policy = policyFrom(null);
    expect(policy.files.builtinCount).toBe(BUILTIN_SENSITIVE_PATTERNS.length);
    expect(policy.approval.read).toBe('deny');
  });
});

describe('approval rules', () => {
  it('defaults read tools to allow; the admin can require approval', () => {
    expect(policyFrom(ADMIN).approval.read).toBe('allow');
    expect(
      policyFrom({ ...ADMIN, tools: { ...ADMIN.tools, approval: { read: 'ask' } } }).approval.read,
    ).toBe('ask');
  });

  it('lets the user tighten but not loosen the admin rule', () => {
    expect(policyFrom(ADMIN, { restrictions: { approval: { read: 'ask' } } }).approval.read).toBe(
      'ask',
    );
    const loosened = policyFrom(
      { ...ADMIN, tools: { ...ADMIN.tools, approval: { read: 'ask' } } },
      { restrictions: { approval: { read: 'allow' } } },
    );
    expect(loosened.approval.read).toBe('ask');
    expect(loosened.notes.some((n) => n.kind === 'user_rule_ignored')).toBe(true);
  });
});

describe('approval engine', () => {
  const request = { tool: 'read_file', category: 'read' as const, summary: 'a.ts' };
  const signal = new AbortController().signal;

  function port(answer: Awaited<ReturnType<ApprovalPort['request']>>): ApprovalPort {
    return { interactive: true, request: vi.fn(() => Promise.resolve(answer)) };
  }

  it('applies allow and deny rules without asking', async () => {
    const asked = port({ approved: true, scope: 'once' });
    expect(await new ApprovalEngine({ read: 'allow' }, asked).authorize(request, signal)).toEqual({
      allowed: true,
      by: 'policy',
    });
    expect(await new ApprovalEngine({ read: 'deny' }, asked).authorize(request, signal)).toEqual({
      allowed: false,
      by: 'policy',
    });
    expect(asked.request).not.toHaveBeenCalled();
  });

  it('treats a category without a rule as "ask"', async () => {
    const engine = new ApprovalEngine({}, NON_INTERACTIVE_APPROVALS);
    expect(engine.rule('write')).toBe('ask');
  });

  it('refuses "ask" in non-interactive runs', async () => {
    const engine = new ApprovalEngine({ read: 'ask' }, NON_INTERACTIVE_APPROVALS);
    expect(await engine.authorize(request, signal)).toEqual({
      allowed: false,
      by: 'non_interactive',
    });
  });

  it('asks once per call, or once per session for a session approval', async () => {
    const once = port({ approved: true, scope: 'once' });
    const engine = new ApprovalEngine({ read: 'ask' }, once);
    await engine.authorize(request, signal);
    await engine.authorize(request, signal);
    expect(once.request).toHaveBeenCalledTimes(2);

    const session = port({ approved: true, scope: 'session' });
    const remembering = new ApprovalEngine({ read: 'ask' }, session);
    expect(await remembering.authorize(request, signal)).toMatchObject({ by: 'user' });
    expect(await remembering.authorize(request, signal)).toEqual({ allowed: true, by: 'session' });
    // Another tool is still asked about.
    await remembering.authorize({ ...request, tool: 'search_text' }, signal);
    expect(session.request).toHaveBeenCalledTimes(2);
    remembering.reset();
    await remembering.authorize(request, signal);
    expect(session.request).toHaveBeenCalledTimes(3);
  });

  it('records a refusal by the user', async () => {
    const engine = new ApprovalEngine({ read: 'ask' }, port({ approved: false }));
    expect(await engine.authorize(request, signal)).toEqual({ allowed: false, by: 'user' });
  });
});

describe('write approval and approval modes (ADR 0005 §8)', () => {
  it('defaults to asking for writes and to the manual mode only', () => {
    const p = policyFrom(ADMIN);
    expect(p.approval.write).toBe('ask');
    expect(p.approvalModes).toEqual(['manual']);
    // Without an admin policy nothing may be written at all.
    expect(policyFrom(null).approval.write).toBe('deny');
    expect(policyFrom(null).approvalModes).toEqual(['manual']);
  });

  it('keeps manual available and drops nothing the admin listed', () => {
    const p = policyFrom({ ...ADMIN, tools: { ...ADMIN.tools, approvalModes: ['auto'] } });
    expect(p.approvalModes).toEqual(['manual', 'auto']);
  });

  it('lets the user tighten but not loosen the write rule', () => {
    const open = { ...ADMIN, tools: { ...ADMIN.tools, approval: { write: 'allow' } } };
    expect(policyFrom(open, { restrictions: { approval: { write: 'ask' } } }).approval.write).toBe(
      'ask',
    );
    const loosened = policyFrom(ADMIN, { restrictions: { approval: { write: 'allow' } } });
    expect(loosened.approval.write).toBe('ask');
    expect(loosened.notes.some((n) => n.detail.startsWith('approval.write'))).toBe(true);
  });

  it('selects modes within the admin list and the model ceiling', () => {
    expect(selectableApprovalModes(['manual', 'auto-edit', 'auto'], 'auto')).toEqual([
      'manual',
      'auto-edit',
      'auto',
    ]);
    expect(selectableApprovalModes(['manual', 'auto-edit', 'auto'], 'manual')).toEqual(['manual']);
    expect(selectableApprovalModes(['manual', 'auto'], 'auto')).toEqual(['manual', 'auto']);
    expect(effectiveApprovalMode('auto', ['manual', 'auto-edit'], 'auto')).toBe('auto-edit');
    expect(effectiveApprovalMode('auto-edit', ['manual', 'auto'], 'auto')).toBe('manual');
  });

  it.each<[ApprovalRule, ApprovalMode, ApprovalRule]>([
    ['allow', 'manual', 'ask'],
    ['allow', 'auto-edit', 'allow'],
    ['allow', 'auto', 'allow'],
    ['ask', 'auto', 'ask'],
    ['deny', 'auto', 'deny'],
  ])('write rule %s in %s mode → %s', (rule, mode, expected) => {
    expect(
      new ApprovalEngine({ write: rule }, NON_INTERACTIVE_APPROVALS).decide('write', mode),
    ).toBe(expected);
  });

  it('runs commands without asking only in auto mode with the admin rule "allow" (ADR 0006 C)', () => {
    const open = new ApprovalEngine({ execute: 'allow' }, NON_INTERACTIVE_APPROVALS);
    expect(open.decide('execute', 'manual')).toBe('ask');
    expect(open.decide('execute', 'auto-edit')).toBe('ask');
    expect(open.decide('execute', 'auto')).toBe('allow');
    const asking = new ApprovalEngine({ execute: 'ask' }, NON_INTERACTIVE_APPROVALS);
    expect(asking.decide('execute', 'auto')).toBe('ask');
  });

  it('marks automatic approvals and keeps session grants per file', async () => {
    const signal = new AbortController().signal;
    const write = (path: string) => ({
      tool: 'edit_file',
      category: 'write' as const,
      summary: path,
      grantKey: `write:${path}`,
    });
    const auto = new ApprovalEngine({ write: 'allow' }, NON_INTERACTIVE_APPROVALS);
    expect(await auto.authorize(write('a.ts'), signal, 'auto-edit')).toEqual({
      allowed: true,
      by: 'auto',
    });
    const request = vi.fn(() => Promise.resolve({ approved: true, scope: 'session' } as const));
    const engine = new ApprovalEngine({ write: 'ask' }, { interactive: true, request });
    await engine.authorize(write('a.ts'), signal);
    expect(await engine.authorize(write('a.ts'), signal)).toEqual({ allowed: true, by: 'session' });
    await engine.authorize(write('b.ts'), signal);
    expect(request).toHaveBeenCalledTimes(2);
  });
});
