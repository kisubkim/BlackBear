// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { Logger, MemorySink } from '@blackbear/telemetry';
import { Agent, Conversation, EventDispatcher } from '@blackbear/core';
import type { AgentEvent } from '@blackbear/core';
import type { AgentMode, ApprovalPort } from '@blackbear/policy';
import { MockProvider } from '@blackbear/providers';
import type { MockTurn } from '@blackbear/providers';
import { ToolRegistry, builtinTools } from '@blackbear/tools';
import type { Tool } from '@blackbear/tools';
import { policyFrom } from '../../policy/test/helpers.js';

const SECRET = 'ghp_abcdefghijklmnopqrstuvwxyz0123';

/** An MCP tool as connectMcpServers makes it (ADR 0035), without the network. */
function mcpTool(server: string, name: string, category: Tool['category'], out: string): Tool {
  return {
    spec: {
      name: `mcp__${server}__${name}`,
      description: `[MCP 서버 ${server}] ${name}`,
      parameters: { type: 'object', properties: { q: { type: 'string' } } },
    },
    trust: 'mcp',
    category,
    capabilities: ['mcp.call'],
    summarize: () => `${server} · ${name}`,
    execute: () => Promise.resolve(out),
  };
}

function harness(options: {
  mode: AgentMode;
  script: MockTurn[];
  approvals?: ApprovalPort;
  servers?: Record<string, unknown>;
}) {
  const provider = new MockProvider({ script: options.script });
  const dispatcher = new EventDispatcher();
  const events: AgentEvent[] = [];
  dispatcher.on('*', (e) => events.push(e));
  const sink = new MemorySink();
  const agent = new Agent(new Conversation('system'), {
    provider,
    model: 'mock-echo',
    mode: options.mode,
    tools: new ToolRegistry([
      ...builtinTools(),
      mcpTool('jira', 'create_issue', 'execute', `만들었습니다 ${SECRET}`),
      mcpTool('docs', 'search', 'read', '문서 결과'),
      mcpTool('gone', 'search', 'read', '쓰이면 안 됨'),
    ]),
    policy: policyFrom({
      schemaVersion: 3,
      modelProfiles: { 'mock-echo': { maxMode: 'auto' } },
      mcp: {
        servers: options.servers ?? {
          jira: { url: 'https://mcp.corp.local/jira' },
          docs: { url: 'https://mcp.corp.local/docs', category: 'read' },
        },
      },
    }),
    ...(options.approvals ? { approvals: options.approvals } : {}),
    events: dispatcher,
    logger: new Logger({ level: 'debug', sink }),
    maxIterations: 8,
    turnTimeoutMs: 5_000,
    maxContextChars: 100_000,
    workspaceRoot: mkdtempSync(join(tmpdir(), 'bb-mcp-agent-')),
  });
  const offered = (): string[] =>
    (provider.requests.at(0)?.tools ?? [])
      .map((t) => t.name)
      .filter((n) => n.startsWith('mcp__'))
      .sort();
  return { agent, events, provider, offered, logs: () => JSON.stringify(sink.records) };
}

const done: MockTurn = { text: '끝' };

describe('MCP tools in the agent (ADR 0035)', () => {
  it('offers the listed servers’ tools as the mode allows their category', async () => {
    const manual = harness({ mode: 'manual', script: [done] });
    await manual.agent.runTurn('안녕');
    expect(manual.offered()).toEqual(['mcp__docs__search', 'mcp__jira__create_issue']);
    // Plan takes no "execute"; the read-only server stays.
    const plan = harness({ mode: 'plan', script: [done] });
    await plan.agent.runTurn('안녕');
    expect(plan.offered()).toEqual(['mcp__docs__search']);
  });

  it('asks like a command in manual mode, per tool, and masks secrets in the answer', async () => {
    const request = vi.fn(() => Promise.resolve({ approved: true, scope: 'session' } as const));
    const call: MockTurn = {
      toolCalls: [{ name: 'mcp__jira__create_issue', arguments: { q: '버그' } }],
    };
    const h = harness({
      mode: 'manual',
      approvals: { interactive: true, request },
      script: [call, call, done],
    });
    await h.agent.runTurn('이슈 만들어');
    // "For this session" covered this tool only: the second call did not ask again.
    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith(
      expect.objectContaining({
        tool: 'mcp__jira__create_issue',
        category: 'execute',
        summary: 'jira · create_issue',
      }),
      expect.any(AbortSignal),
    );
    const results = h.events.filter((e) => e.type === 'tool_result');
    expect(results.map((e) => e.ok)).toEqual([true, true]);
    expect(JSON.stringify(h.provider.requests)).not.toContain(SECRET);
    expect(h.logs()).toContain('security.tool.allowed');
    expect(h.logs()).not.toContain('만들었습니다');
  });

  it('refuses a tool of a server the policy does not list, even when the model names it', async () => {
    const h = harness({
      mode: 'auto',
      script: [{ toolCalls: [{ name: 'mcp__gone__search', arguments: {} }] }, done],
    });
    await h.agent.runTurn('검색');
    expect(h.offered()).not.toContain('mcp__gone__search');
    expect(h.events.find((e) => e.type === 'tool_denied')).toMatchObject({
      toolName: 'mcp__gone__search',
      reason: 'not_allowlisted',
    });
    expect(h.events.some((e) => e.type === 'tool_result')).toBe(false);
  });
});
