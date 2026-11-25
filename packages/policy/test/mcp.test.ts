// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { describe, expect, it } from 'vitest';
import { evaluateToolPermission, mcpServerOf, mcpToolName } from '@blackbear/policy';
import type { ToolCategory } from '@blackbear/policy';
import { policyFrom } from './helpers.js';

const JIRA = 'https://mcp.corp.local/jira/mcp';

const admin = (servers: unknown, extra: object = {}) => ({
  schemaVersion: 3,
  modelProfiles: { '*': { maxMode: 'auto' } },
  mcp: { servers },
  ...extra,
});

const subject = (name: string, category: ToolCategory) => ({
  name,
  trust: 'mcp' as const,
  category,
  capabilities: ['mcp.call' as const],
});

describe('MCP servers in the policy (ADR 0035)', () => {
  it('has none by default and none without an admin policy', () => {
    expect(policyFrom({ schemaVersion: 3 }).mcp.servers).toEqual([]);
    expect(policyFrom(null).mcp.servers).toEqual([]);
  });

  it('takes the admin servers with their category (execute by default)', () => {
    const p = policyFrom(
      admin({ jira: { url: JIRA, tools: ['search'] }, docs: { url: JIRA, category: 'read' } }),
    );
    expect(p.mcp.servers.map((s) => [s.name, s.category, s.tools])).toEqual([
      ['docs', 'read', null],
      ['jira', 'execute', ['search']],
    ]);
  });

  it('lets the user only leave servers out, and drops refused addresses with a note', () => {
    expect(
      policyFrom(admin({ jira: { url: JIRA } }), { mcp: { disabled: ['jira'] } }).mcp.servers,
    ).toEqual([]);
    expect(() => policyFrom(admin({}), { mcp: { servers: {} } })).toThrow();
    const tls = policyFrom(
      admin(
        { plain: { url: 'http://mcp.corp.local/mcp' } },
        { network: { model: { requireTls: true } } },
      ),
    );
    expect(tls.mcp.servers).toEqual([]);
    expect(tls.notes.some((n) => n.detail.includes('mcp.servers.plain'))).toBe(true);
    const denied = policyFrom(
      admin(
        { ext: { url: 'https://mcp.example.com/mcp' } },
        { network: { model: { deny: ['example.com'] } } },
      ),
    );
    expect(denied.mcp.servers).toEqual([]);
    // Names go into tool names: plain ones only.
    expect(() => policyFrom(admin({ 'Bad Name': { url: JIRA } }))).toThrow();
  });

  it('allows a tool only of a listed server, and only where the mode allows its category', () => {
    const p = policyFrom(admin({ jira: { url: JIRA }, docs: { url: JIRA, category: 'read' } }));
    const profile = { maxMode: 'auto' as const, tools: [], maxIterations: null };
    const scope = (mode: 'plan' | 'manual' | 'research') => ({ profile, mode });
    const jira = subject(mcpToolName('jira', 'create_issue'), 'execute');
    const docs = subject(mcpToolName('docs', 'search'), 'read');
    expect(evaluateToolPermission(jira, p, scope('manual'))).toEqual({ allowed: true });
    // Not in tools.allowed and not in the profile's list: the server entry is the permission.
    expect(evaluateToolPermission(docs, p, scope('plan'))).toEqual({ allowed: true });
    expect(evaluateToolPermission(jira, p, scope('plan'))).toEqual({
      allowed: false,
      reason: 'mode_not_permitted',
    });
    // Research reaches only the web and its folder.
    expect(evaluateToolPermission(docs, p, scope('research')).allowed).toBe(false);
    const other = subject(mcpToolName('wiki', 'search'), 'read');
    expect(evaluateToolPermission(other, p, scope('manual'))).toEqual({
      allowed: false,
      reason: 'not_allowlisted',
    });
    // A name that looks like MCP but is not an MCP tool is a normal, unknown tool.
    expect(
      evaluateToolPermission({ ...docs, trust: 'builtin', capabilities: [] }, p, scope('manual')),
    ).toEqual({ allowed: false, reason: 'not_allowlisted' });
  });

  it('makes model-safe tool names', () => {
    expect(mcpToolName('jira', 'create.issue v2')).toBe('mcp__jira__create_issue_v2');
    expect(mcpToolName('jira', 'x'.repeat(100))).toHaveLength(64);
    expect(mcpServerOf('mcp__jira__search')).toBe('jira');
    expect(mcpServerOf('read_file')).toBeNull();
  });
});
