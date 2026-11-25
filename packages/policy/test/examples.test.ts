// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { UserConfigSchema, parseAdminPolicy } from '@blackbear/policy';
import { policyFrom } from './helpers.js';

const example = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`../../../examples/${name}`, import.meta.url), 'utf8'));

describe('telemetry and update examples (docs/TELEMETRY_AND_UPDATES.md)', () => {
  it('are a valid policy and user config that turn both on', () => {
    const raw = example('admin-policy.telemetry-updates.example.json');
    expect(parseAdminPolicy(raw).success).toBe(true);
    const policy = policyFrom(raw, example('config.telemetry-updates.example.json'));
    expect(policy.telemetry.otlp?.endpoint).toBe('https://otel.corp.local:4318');
    expect(policy.updates).toMatchObject({
      mode: 'auto',
      source: 'https://files.corp.local/blackbear/mirror',
      notify: true,
    });
    expect(UserConfigSchema.safeParse(example('config.company-default.example.json')).success).toBe(
      true,
    );
  });

  it('turn on sub-agents and background tasks (docs/MULTI_AGENT.md)', () => {
    const raw = example('admin-policy.multi-agent.example.json');
    expect(parseAdminPolicy(raw).success).toBe(true);
    const policy = policyFrom(raw, example('config.multi-agent.example.json'));
    expect(policy.tools.allowed).toEqual(
      expect.arrayContaining(['delegate_tasks', 'apply_changes']),
    );
    expect(policy.agent.subagents).toMatchObject({ maxParallel: 2, maxTasks: 6 });
    expect(policy.agent.tasks.maxParallel).toBe(2);
  });

  it('turn on skills, the user narrowing them (docs/SKILLS.md)', () => {
    const raw = example('admin-policy.skills.example.json');
    expect(parseAdminPolicy(raw).success).toBe(true);
    const policy = policyFrom(raw, example('config.skills.example.json'));
    expect(policy.skills).toEqual({
      sources: ['admin', 'user'],
      disabled: ['commit-message'],
      zipSha256: null,
    });
    expect(policy.tools.allowed).toContain('use_skill');
  });

  it('list MCP servers, the user leaving one out (docs/MCP.md)', () => {
    const raw = example('admin-policy.mcp.example.json');
    expect(parseAdminPolicy(raw).success).toBe(true);
    expect(policyFrom(raw, {}, 'linux').mcp.servers.map((s) => [s.name, s.category])).toEqual([
      ['docs', 'read'],
      ['jira', 'execute'],
    ]);
    // The local (stdio) server is for Windows PCs only.
    const win = policyFrom(raw, {}, 'win32').mcp.servers;
    expect(win.map((s) => s.name)).toEqual(['docs', 'jira', 'local-wiki']);
    expect(win[2]?.stdio?.envFrom).toEqual({ WIKI_TOKEN: 'WIKI_TOKEN' });
    const narrowed = policyFrom(raw, example('config.mcp.example.json'), 'linux');
    expect(narrowed.mcp.servers.map((s) => s.name)).toEqual(['docs']);
  });
});
