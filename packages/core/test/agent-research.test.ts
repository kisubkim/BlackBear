// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Agent, Conversation, EventDispatcher } from '@blackbear/core';
import type { AgentEvent } from '@blackbear/core';
import { MockProvider } from '@blackbear/providers';
import type { MockTurn } from '@blackbear/providers';
import { ToolRegistry, builtinTools, readProjectFiles } from '@blackbear/tools';
import type { WebAccess } from '@blackbear/tools';
import { SensitivePathMatcher } from '@blackbear/policy';
import { policyFrom } from '../../policy/test/helpers.js';

const SECRET = 'WORKSPACE-ONLY-7f3a';

let workspace: string;

beforeEach(() => {
  workspace = mkdtempSync(join(tmpdir(), 'blackbear-research-'));
  writeFileSync(join(workspace, 'secret.ts'), `export const key = '${SECRET}';\n`);
  writeFileSync(join(workspace, 'BLACKBEAR.md'), `# 지침\n${SECRET}\n`);
});

afterEach(() => {
  rmSync(workspace, { recursive: true, force: true });
});

const web: WebAccess = {
  search: {
    provider: 'searxng',
    url: 'http://127.0.0.1:9',
    engines: [],
    maxResults: 5,
    fallbacks: [],
  },
  fetch: { enabled: true, deny: [], maxBytes: 10_000 },
  urls: new Set(),
  addressAllowed: () => true,
  ports: new Set(['']),
  timeoutMs: 1_000,
  env: {},
};

const ADMIN = {
  schemaVersion: 3,
  modelProfiles: { 'mock-echo': {} },
  tools: {
    allowed: [
      'read_file',
      'list_dir',
      'search_text',
      'create_file',
      'edit_file',
      'git_status',
      'web_search',
      'web_fetch',
    ],
  },
  web: { search: { url: 'http://127.0.0.1:9' } },
};

function harness(
  script: MockTurn[],
  options: { web?: boolean; researchDir?: string | null; admin?: unknown } = {},
) {
  const provider = new MockProvider({ script });
  const events: AgentEvent[] = [];
  const dispatcher = new EventDispatcher();
  dispatcher.on('*', (e) => events.push(e));
  const files = new SensitivePathMatcher([]);
  const researchDir =
    options.researchDir === null ? undefined : (options.researchDir ?? join(workspace, 'research'));
  const agent = new Agent(new Conversation('system'), {
    provider,
    model: 'mock-echo',
    mode: 'research',
    tools: new ToolRegistry(builtinTools()),
    ...(options.web === false ? {} : { web }),
    projectFiles: () => readProjectFiles(workspace, files),
    policy: policyFrom(options.admin ?? ADMIN),
    events: dispatcher,
    maxIterations: 6,
    turnTimeoutMs: 5_000,
    maxContextChars: 100_000,
    workspaceRoot: workspace,
    ...(researchDir === undefined ? {} : { researchDir }),
  });
  const results = () =>
    events.filter(
      (e): e is Extract<AgentEvent, { type: 'tool_result' }> => e.type === 'tool_result',
    );
  return { agent, provider, events, results };
}

describe('research mode (ADR 0021 §8)', () => {
  it('needs a search server and a research folder', () => {
    expect(harness([], { web: false }).agent.mode).toBe('plan');
    expect(harness([], { web: false }).agent.modes).not.toContain('research');
    expect(harness([], { researchDir: null }).agent.mode).toBe('plan');
    const listed = { ...ADMIN, modes: { allowed: ['manual'] } };
    expect(harness([], { admin: listed }).agent.mode).toBe('plan');
    const { agent } = harness([]);
    expect(agent.mode).toBe('research');
    // Choosing research is the consent to search; no /search on needed.
    expect(agent.webSearch).toBe('on');
  });

  it('offers files, web and questions but not Git or anything outside the research folder', async () => {
    const { agent, provider } = harness([{ text: '끝' }]);
    await agent.runTurn('조사해줘');
    const offered = provider.requests[0]?.tools?.map((t) => t.name) ?? [];
    expect(offered).toEqual(
      expect.arrayContaining(['read_file', 'create_file', 'web_search', 'web_fetch']),
    );
    expect(offered).not.toContain('git_status');
    // Project files are workspace content and stay out of the prompt.
    expect(JSON.stringify(provider.requests[0]?.messages)).not.toContain(SECRET);
    expect(agent.projectFiles.instructions).toBeNull();
  });

  it('keeps file tools inside the research folder', async () => {
    const { agent, provider, results } = harness([
      { toolCalls: [{ name: 'read_file', arguments: { path: 'secret.ts' } }] },
      { toolCalls: [{ name: 'read_file', arguments: { path: '../secret.ts' } }] },
      { toolCalls: [{ name: 'search_text', arguments: { query: 'WORKSPACE' } }] },
      { text: '끝' },
    ]);
    await agent.runTurn('파일을 읽어줘');
    expect(results().map((r) => r.ok)).toEqual([false, false, true]);
    expect(JSON.stringify(provider.requests)).not.toContain(SECRET);
    expect(existsSync(join(workspace, 'research'))).toBe(true);
  });

  it('writes documents into the research folder without a question, and nothing else', async () => {
    const { agent, events, results } = harness([
      {
        toolCalls: [
          {
            name: 'create_file',
            arguments: { path: 'notes.md', content: '# 조사\n출처: https://example.com\n' },
          },
        ],
      },
      { toolCalls: [{ name: 'create_file', arguments: { path: 'tool.ts', content: 'x' } }] },
      { text: '끝' },
    ]);
    await agent.runTurn('정리해줘');
    expect(results().map((r) => r.ok)).toEqual([true]);
    expect(events.find((e) => e.type === 'tool_denied')).toMatchObject({
      reason: 'mode_not_permitted',
    });
    expect(readFileSync(join(workspace, 'research', 'notes.md'), 'utf8')).toContain('출처');
    expect(existsSync(join(workspace, 'notes.md'))).toBe(false);
    expect(existsSync(join(workspace, 'research', 'tool.ts'))).toBe(false);
  });

  it('refuses a research folder that links outside the workspace', async () => {
    const outside = mkdtempSync(join(tmpdir(), 'blackbear-outside-'));
    writeFileSync(join(outside, 'other.md'), SECRET);
    try {
      symlinkSync(outside, join(workspace, 'research'), 'junction');
      const { agent, provider, results } = harness([
        { toolCalls: [{ name: 'read_file', arguments: { path: 'other.md' } }] },
        { text: '끝' },
      ]);
      await agent.runTurn('읽어줘');
      expect(results()[0]?.ok).toBe(false);
      expect(JSON.stringify(provider.requests)).not.toContain(SECRET);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it('starts a new conversation when moving into or out of research mode', async () => {
    const { agent } = harness([{ text: '하나' }, { text: '둘' }, { text: '셋' }]);
    let resets = 0;
    agent.onConversationReset(() => resets++);
    await agent.runTurn('조사');
    expect(agent.conversation.length).toBeGreaterThan(0);
    expect(agent.setMode('manual')).toBe('manual');
    expect(agent.conversation.length).toBe(0);
    expect(resets).toBe(1);
    await agent.runTurn('작업');
    // Between workspace modes the conversation stays.
    agent.setMode('plan');
    expect(agent.conversation.length).toBeGreaterThan(0);
    agent.setMode('research');
    expect(agent.conversation.length).toBe(0);
    expect(resets).toBe(2);
    // Nothing to clear: no reset.
    agent.setMode('manual');
    expect(resets).toBe(2);
  });

  it('refuses a misconfigured research folder', async () => {
    mkdirSync(join(workspace, 'sub'));
    const { agent, results } = harness(
      [{ toolCalls: [{ name: 'list_dir', arguments: { path: '.' } }] }, { text: '끝' }],
      { researchDir: workspace },
    );
    await agent.runTurn('목록');
    expect(results()[0]?.ok).toBe(false);
  });
});
