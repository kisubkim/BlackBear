// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { describe, expect, it } from 'vitest';
import {
  UserConfigSchema,
  crossesResearch,
  evaluateToolPermission,
  isResearchDir,
} from '@blackbear/policy';
import type { ToolCapability, ToolCategory } from '@blackbear/policy';
import { policyFrom } from './helpers.js';

const policy = policyFrom({
  schemaVersion: 3,
  modelProfiles: { '*': {} },
  tools: {
    allowed: ['read_file', 'create_file', 'git_status', 'git_commit', 'web_search', 'run_command'],
  },
  execution: { shell: 'enabled', isolation: ['none'] },
  web: { search: { url: 'http://127.0.0.1:9' } },
});
const profile = policy.models.profiles['*'];

function decide(name: string, category: ToolCategory, capabilities: ToolCapability[]): boolean {
  if (!profile) throw new Error('no profile');
  return evaluateToolPermission({ name, trust: 'builtin', category, capabilities }, policy, {
    profile,
    mode: 'research',
  }).allowed;
}

describe('unlisted hosts for commands (ADR 0021 §3)', () => {
  const admin = (unlisted?: 'deny' | 'ask') => ({
    schemaVersion: 3,
    execution: { shell: 'enabled', isolation: ['wsl', 'linux'] },
    network: { tools: { mode: 'allowlist', ...(unlisted ? { unlisted } : {}) } },
  });

  it('refuses by default; the admin may ask; the user may only turn asking off', () => {
    expect(policyFrom(admin(), {}, 'linux').execution.network.unlisted).toBe('deny');
    expect(policyFrom(admin('ask'), {}, 'linux').execution.network.unlisted).toBe('ask');
    const narrowed = policyFrom(admin('ask'), { execution: { unlisted: 'deny' } }, 'linux');
    expect(narrowed.execution.network.unlisted).toBe('deny');
    const widened = policyFrom(admin('deny'), { execution: { unlisted: 'ask' } }, 'linux');
    expect(widened.execution.network.unlisted).toBe('deny');
    expect(widened.notes.some((n) => n.detail.startsWith('execution.unlisted'))).toBe(true);
  });
});

describe('research mode in the policy (ADR 0021 §8)', () => {
  it('offers only files, web, questions and time', () => {
    expect(decide('read_file', 'read', ['fs.read'])).toBe(true);
    expect(decide('create_file', 'write', ['fs.write'])).toBe(true);
    expect(decide('web_search', 'network', ['web.access'])).toBe(true);
    expect(decide('git_status', 'read', ['git.read'])).toBe(false);
    expect(decide('git_commit', 'commit', ['git.write'])).toBe(false);
    expect(decide('run_command', 'execute', ['shell.exec'])).toBe(false);
  });

  it('starts a new conversation only across the research boundary', () => {
    expect(crossesResearch('research', 'plan')).toBe(true);
    expect(crossesResearch('auto', 'research')).toBe(true);
    expect(crossesResearch('plan', 'auto')).toBe(false);
    expect(crossesResearch('research', 'research')).toBe(false);
  });

  it('accepts a research folder only below the workspace', () => {
    for (const ok of ['research', 'docs/research', './notes', 'docs\\조사']) {
      expect(isResearchDir(ok)).toBe(true);
    }
    for (const bad of [
      '',
      '.',
      './',
      '..',
      '../out',
      'a/../../b',
      '/abs',
      '\\abs',
      'C:\\x',
      'c:x',
      ' research',
    ]) {
      expect(isResearchDir(bad)).toBe(false);
    }
    expect(UserConfigSchema.parse({}).research.outputDir).toBe('research');
    expect(UserConfigSchema.safeParse({ research: { outputDir: '../x' } }).success).toBe(false);
  });
});
