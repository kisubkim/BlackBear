// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { describe, expect, it, vi } from 'vitest';
import {
  ApprovalEngine,
  BUILTIN_SENSITIVE_PATTERNS,
  NON_INTERACTIVE_APPROVALS,
  SensitivePathMatcher,
  describeMode,
  modeOutcome,
  effectiveMode,
  isDocumentPath,
  selectableModes,
} from '@blackbear/policy';
import type { AgentMode, ApprovalPort, ApprovalRule } from '@blackbear/policy';
import { policyFrom } from './helpers.js';

const ADMIN = {
  schemaVersion: 3,
  modelProfiles: { '*': { maxMode: 'plan' } },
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
    expect(policyFrom({ ...ADMIN, modes: { approval: { read: 'ask' } } }).approval.read).toBe(
      'ask',
    );
  });

  it('lets the user tighten but not loosen the admin rule', () => {
    expect(policyFrom(ADMIN, { restrictions: { approval: { read: 'ask' } } }).approval.read).toBe(
      'ask',
    );
    const loosened = policyFrom(
      { ...ADMIN, modes: { approval: { read: 'ask' } } },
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
    // Another read tool is covered too: the grant is for all reads.
    expect(await remembering.authorize({ ...request, tool: 'search_text' }, signal)).toEqual({
      allowed: true,
      by: 'session',
    });
    expect(session.request).toHaveBeenCalledTimes(1);
    remembering.reset();
    await remembering.authorize(request, signal);
    expect(session.request).toHaveBeenCalledTimes(2);
  });

  it('records a refusal by the user', async () => {
    const engine = new ApprovalEngine({ read: 'ask' }, port({ approved: false }));
    expect(await engine.authorize(request, signal)).toEqual({ allowed: false, by: 'user' });
  });
});

describe('write approval and modes (ADR 0007)', () => {
  it('lets the mode decide by default and offers every mode', () => {
    const p = policyFrom(ADMIN);
    expect(p.approval).toEqual({
      read: 'allow',
      write: 'allow',
      commit: 'allow',
      execute: 'allow',
      network: 'allow',
    });
    // A v3 policy without modes.allowed offers every mode, research included (ADR 0021 §8).
    expect(p.modes).toEqual(['research', 'plan', 'manual', 'auto-edit', 'auto']);
    // Without an admin policy nothing may be written at all, and only Plan is offered.
    expect(policyFrom(null).approval.write).toBe('deny');
    expect(policyFrom(null).modes).toEqual(['plan']);
  });

  it('keeps Plan available and drops nothing the admin listed', () => {
    const p = policyFrom({ ...ADMIN, modes: { allowed: ['auto'] } });
    expect(p.modes).toEqual(['plan', 'auto']);
  });

  it('reads the approval modes of v2 files as manual plus the listed ones, with v2 defaults', () => {
    const v2 = {
      schemaVersion: 2,
      tools: { allowed: ['read_file'], approvalModes: ['auto-edit'] },
    };
    const p = policyFrom(v2);
    expect(p.modes).toEqual(['plan', 'manual', 'auto-edit']);
    // v2 asked for writes, commits and commands unless the file said otherwise.
    expect(p.approval).toMatchObject({
      read: 'allow',
      write: 'ask',
      commit: 'ask',
      execute: 'ask',
    });
    expect(policyFrom({ schemaVersion: 2 }).modes).toEqual(['plan', 'manual']);
  });

  it('lets the user tighten but not loosen the write rule', () => {
    expect(policyFrom(ADMIN, { restrictions: { approval: { write: 'ask' } } }).approval.write).toBe(
      'ask',
    );
    const asking = { ...ADMIN, modes: { approval: { write: 'ask' } } };
    const loosened = policyFrom(asking, { restrictions: { approval: { write: 'allow' } } });
    expect(loosened.approval.write).toBe('ask');
    expect(loosened.notes.some((n) => n.detail.startsWith('approval.write'))).toBe(true);
  });

  it('selects modes within the admin list and the model ceiling', () => {
    const all = ['plan', 'manual', 'auto-edit', 'auto'] as const;
    expect(selectableModes(all, 'auto')).toEqual(all);
    expect(selectableModes(all, 'manual')).toEqual(['plan', 'manual']);
    expect(selectableModes(['manual', 'auto'], 'auto')).toEqual(['plan', 'manual', 'auto']);
    expect(selectableModes(['auto'], 'plan')).toEqual(['plan']);
    expect(effectiveMode('auto', ['manual', 'auto-edit'], 'auto')).toBe('auto-edit');
    expect(effectiveMode('auto-edit', ['manual', 'auto'], 'auto')).toBe('manual');
    expect(effectiveMode('auto', all, 'plan')).toBe('plan');
    // Research is offered only when listed, under any model ceiling; unlisted it falls to Plan.
    expect(selectableModes(['research', 'manual'], 'plan')).toEqual(['research', 'plan']);
    expect(effectiveMode('research', ['manual'], 'auto')).toBe('plan');
    expect(effectiveMode('research', ['research'], 'plan')).toBe('research');
  });

  it('combines mode and rule into what a call does', () => {
    expect(modeOutcome('plan', 'execute', 'allow')).toBe('off');
    expect(modeOutcome('plan', 'write', 'allow')).toBe('ask');
    expect(modeOutcome('auto-edit', 'write', 'allow')).toBe('auto');
    expect(modeOutcome('auto-edit', 'commit', 'allow')).toBe('ask');
    expect(modeOutcome('auto', 'commit', 'ask')).toBe('ask');
    expect(modeOutcome('auto', 'execute', 'deny')).toBe('deny');
    const all = new Set(['read', 'write', 'commit', 'execute'] as const);
    const rules = { read: 'allow', write: 'allow', commit: 'ask', execute: 'deny' } as const;
    expect(describeMode('plan', rules, all)).toBe(
      '읽기 자동 · 문서 쓰기 승인 · 커밋 없음 · 명령 실행 없음',
    );
    expect(describeMode('auto', rules, all)).toBe(
      '읽기 자동 · 파일 쓰기 자동 · 커밋 승인 · 명령 실행 금지',
    );
    // Only categories with usable tools are listed.
    expect(describeMode('manual', rules, new Set(['read'] as const))).toBe('읽기 자동');
    expect(describeMode('manual', rules, new Set())).toBe('쓸 수 있는 도구 없음');
  });

  it('lets Plan write documents only (by extension)', () => {
    expect(isDocumentPath('docs/PLAN.md')).toBe(true);
    expect(isDocumentPath('notes\\todo.TXT')).toBe(true);
    expect(isDocumentPath('README.rst')).toBe(true);
    expect(isDocumentPath('src/index.ts')).toBe(false);
    expect(isDocumentPath('package.json')).toBe(false);
    expect(isDocumentPath('docs/page.mdx')).toBe(false);
    expect(isDocumentPath('.md')).toBe(false);
    expect(isDocumentPath('Makefile')).toBe(false);
  });

  it.each<[ApprovalRule, AgentMode, ApprovalRule]>([
    ['allow', 'plan', 'ask'],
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

  it('runs commands without asking only in auto mode with the admin rule "allow"', () => {
    const open = new ApprovalEngine({ execute: 'allow' }, NON_INTERACTIVE_APPROVALS);
    expect(open.decide('execute', 'plan')).toBe('ask');
    expect(open.decide('execute', 'manual')).toBe('ask');
    expect(open.decide('execute', 'auto-edit')).toBe('ask');
    expect(open.decide('execute', 'auto')).toBe('allow');
    const asking = new ApprovalEngine({ execute: 'ask' }, NON_INTERACTIVE_APPROVALS);
    expect(asking.decide('execute', 'auto')).toBe('ask');
  });

  it('marks automatic approvals; a session grant covers the whole category', async () => {
    const signal = new AbortController().signal;
    const write = (path: string, tool = 'edit_file') => ({
      tool,
      category: 'write' as const,
      summary: path,
    });
    const auto = new ApprovalEngine({ write: 'allow' }, NON_INTERACTIVE_APPROVALS);
    expect(await auto.authorize(write('a.ts'), signal, 'auto-edit')).toEqual({
      allowed: true,
      by: 'auto',
    });
    const request = vi.fn<ApprovalPort['request']>(() =>
      Promise.resolve({ approved: true, scope: 'session' } as const),
    );
    const engine = new ApprovalEngine(
      { read: 'ask', write: 'ask', execute: 'ask' },
      { interactive: true, request },
    );
    await engine.authorize(write('a.ts'), signal);
    // The question says what "for this session" covers.
    expect(request.mock.calls[0]?.[0].grantLabel).toBe('모든 파일 쓰기');
    // Other files and other write tools need no new question.
    expect(await engine.authorize(write('a.ts'), signal)).toEqual({ allowed: true, by: 'session' });
    expect(await engine.authorize(write('b.ts', 'create_file'), signal)).toEqual({
      allowed: true,
      by: 'session',
    });
    expect(request).toHaveBeenCalledTimes(1);
    // Reads are their own category: one question covers every read tool.
    const read = (tool: string) => ({ tool, category: 'read' as const, summary: '' });
    await engine.authorize(read('list_dir'), signal);
    expect(await engine.authorize(read('read_file'), signal)).toEqual({
      allowed: true,
      by: 'session',
    });
    expect(request).toHaveBeenCalledTimes(2);
    // Commands are still asked one by one (ADR 0006).
    const command = (n: number) => ({
      tool: 'run_command',
      category: 'execute' as const,
      summary: 'npm test',
      grantKey: `exec:${n}`,
    });
    await engine.authorize(command(1), signal);
    await engine.authorize(command(2), signal);
    expect(request).toHaveBeenCalledTimes(4);
  });
});
