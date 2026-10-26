// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { createServer } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Logger, MemorySink } from '@blackbear/telemetry';
import { Agent, Conversation, EventDispatcher } from '@blackbear/core';
import type { AgentEvent } from '@blackbear/core';
import { MockProvider } from '@blackbear/providers';
import type { MockTurn } from '@blackbear/providers';
import { ToolRegistry, builtinTools } from '@blackbear/tools';
import type { WebAccess } from '@blackbear/tools';
import { policyFrom } from '../../policy/test/helpers.js';

let server: Server;
let base: string;

beforeAll(async () => {
  server = createServer((req, res) => {
    if (req.url?.startsWith('/search')) {
      res.setHeader('content-type', 'application/json');
      res.end(
        JSON.stringify({ results: [{ url: `${base}/doc`, title: '문서', content: '요약' }] }),
      );
      return;
    }
    res.setHeader('content-type', 'text/html');
    res.end('<p>본문</p>');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => {
  server.close();
});

const searchTurn: MockTurn = {
  toolCalls: [{ name: 'web_search', arguments: { query: '비밀프로젝트 오류 해결' } }],
};
const done: MockTurn = { text: '끝' };

function setup(on: boolean) {
  const web: WebAccess = {
    search: { provider: 'searxng', url: base, engines: [], maxResults: 5, fallbacks: [] },
    fetch: { enabled: true, deny: [], maxBytes: 10_000 },
    urls: new Set(),
    addressAllowed: () => true,
    ports: new Set(['', new URL(base).port]),
    timeoutMs: 5_000,
    env: {},
  };
  const provider = new MockProvider({ script: [searchTurn, done] });
  const sink = new MemorySink();
  const events: AgentEvent[] = [];
  const dispatcher = new EventDispatcher();
  dispatcher.on('*', (e) => events.push(e));
  const agent = new Agent(new Conversation('system'), {
    provider,
    model: 'mock-echo',
    tools: new ToolRegistry(builtinTools()),
    web,
    webSearch: on,
    policy: policyFrom({
      schemaVersion: 3,
      modelProfiles: { 'mock-echo': {} },
      tools: { allowed: ['read_file', 'web_search', 'web_fetch'] },
      web: { search: { url: base } },
    }),
    events: dispatcher,
    logger: new Logger({ level: 'debug', sink }),
    maxIterations: 4,
    turnTimeoutMs: 5_000,
    maxContextChars: 100_000,
    workspaceRoot: '.',
  });
  return { agent, provider, events, web, logs: () => JSON.stringify(sink.records) };
}

describe('web search in the agent (ADR 0009)', () => {
  it('offers nothing while search is off and says how to turn it on', async () => {
    const { agent, provider, events } = setup(false);
    expect(agent.webSearch).toBe('off');
    await agent.runTurn('검색해줘');
    expect(provider.requests[0]?.tools?.map((t) => t.name)).not.toContain('web_search');
    expect(events.find((e) => e.type === 'tool_denied')).toMatchObject({ reason: 'web_off' });
  });

  it('searches in Plan mode without a question and logs only a hash of the query', async () => {
    const { agent, provider, events, web, logs } = setup(true);
    expect(agent.mode).toBe('plan');
    await agent.runTurn(`검색해줘, 참고로 ${base}/given 도 봐`);
    expect(provider.requests[0]?.tools?.map((t) => t.name)).toEqual(
      expect.arrayContaining(['web_search', 'web_fetch']),
    );
    expect(events.find((e) => e.type === 'tool_result')).toMatchObject({ ok: true });
    expect(web.urls).toEqual(new Set([`${base}/given`, `${base}/doc`]));
    expect(logs()).toContain('security.web.searched');
    expect(logs()).not.toContain('비밀프로젝트');
    expect(agent.setWebSearch(false)).toBe('off');
  });
});
