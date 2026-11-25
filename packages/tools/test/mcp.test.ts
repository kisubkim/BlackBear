// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { McpServerPolicy } from '@blackbear/policy';
import { McpClient, McpManager, parseSseMessages, resultText } from '@blackbear/tools';

/** Connects like a session and hands back the tools and status (HTTP servers need no closing). */
async function connectMcpServers(servers: McpServerPolicy[], deps: { waitMs?: number } = {}) {
  const manager = new McpManager(servers, deps);
  const status = await manager.connectAll(null);
  return { tools: manager.tools(), status };
}
import type { ToolContext } from '@blackbear/tools';

/** A small Streamable HTTP MCP server: JSON or event-stream answers, sessions, a token. */
interface Seen {
  method: string;
  session: string | undefined;
  protocol: string | undefined;
  auth: string | undefined;
}
let server: Server;
let base: string;
const seen: Seen[] = [];
let mode: 'json' | 'sse' = 'json';
let sessions = new Set<string>();
let counter = 0;

function reply(res: ServerResponse, id: unknown, result: unknown, session?: string): void {
  const message = JSON.stringify({ jsonrpc: '2.0', id, result });
  const headers: Record<string, string> = session ? { 'mcp-session-id': session } : {};
  if (mode === 'sse') {
    res.writeHead(200, { ...headers, 'content-type': 'text/event-stream' });
    // A progress note first, then the answer, as servers do.
    res.end(
      `: keep-alive\n\nevent: message\ndata: {"jsonrpc":"2.0","method":"notifications/progress","params":{}}\n\nevent: message\ndata: ${message}\n\n`,
    );
  } else {
    res.writeHead(200, { ...headers, 'content-type': 'application/json' });
    res.end(message);
  }
}

function handle(req: IncomingMessage, res: ServerResponse, body: string): void {
  if (req.url === '/moved') {
    res.writeHead(302, { location: `${base}/mcp` }).end();
    return;
  }
  const msg = JSON.parse(body) as { id?: number; method: string; params?: Record<string, unknown> };
  const session = req.headers['mcp-session-id'] as string | undefined;
  seen.push({
    method: msg.method,
    session,
    protocol: req.headers['mcp-protocol-version'] as string | undefined,
    auth: req.headers['authorization'],
  });
  if (req.url === '/secure' && req.headers['authorization'] !== 'Bearer s3cret') {
    res.writeHead(401).end();
    return;
  }
  if (msg.method === 'initialize') {
    const id = `s${++counter}`;
    sessions.add(id);
    reply(res, msg.id, { protocolVersion: '2025-06-18', capabilities: { tools: {} } }, id);
    return;
  }
  if (!session || !sessions.has(session)) {
    res.writeHead(404).end();
    return;
  }
  if (msg.method === 'notifications/initialized') {
    res.writeHead(202).end();
    return;
  }
  if (msg.method === 'tools/list') {
    const page = msg.params?.['cursor'] === 'p2' ? 2 : 1;
    reply(
      res,
      msg.id,
      page === 1
        ? {
            tools: [
              {
                name: 'search',
                description: '이슈 검색',
                inputSchema: { type: 'object', properties: { q: { type: 'string' } } },
              },
            ],
            nextCursor: 'p2',
          }
        : { tools: [{ name: 'create.issue', description: '이슈 만들기' }] },
    );
    return;
  }
  if (msg.method === 'tools/call') {
    const p = msg.params as { name: string; arguments: { q?: string } };
    if (p.name === 'search') {
      reply(res, msg.id, {
        content: [
          { type: 'text', text: `결과: ${p.arguments.q ?? ''}` },
          { type: 'image', data: 'AAAA', mimeType: 'image/png' },
        ],
      });
    } else {
      reply(res, msg.id, { content: [{ type: 'text', text: '권한 없음' }], isError: true });
    }
    return;
  }
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(
    JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: '없는 메서드' } }),
  );
}

beforeAll(async () => {
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (d: Buffer) => (body += d.toString('utf8')));
    req.on('end', () => handle(req, res, body));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  base = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
});
afterAll(() => server.close());
beforeEach(() => {
  seen.length = 0;
  mode = 'json';
  sessions = new Set();
});

const policy = (over: Partial<McpServerPolicy> = {}): McpServerPolicy => ({
  name: 'jira',
  url: `${base}/mcp`,
  stdio: null,
  category: 'execute',
  tools: null,
  apiKeyEnv: null,
  description: null,
  timeoutMs: 5_000,
  ...over,
});
const signal = () => new AbortController().signal;
const ctx = (): ToolContext =>
  ({ signal: signal(), workspaceRoot: '.', opId: 'op' }) as unknown as ToolContext;

describe('MCP client (ADR 0035)', () => {
  for (const m of ['json', 'sse'] as const) {
    it(`initializes once, lists every page and calls tools (${m})`, async () => {
      mode = m;
      const client = new McpClient(policy(), { version: '9.9.9' });
      const tools = await client.listTools(signal());
      expect(tools.map((t) => t.name)).toEqual(['search', 'create.issue']);
      const result = await client.callTool('search', { q: '버그' }, signal());
      expect(result).toEqual({ text: '결과: 버그\n[image 내용은 생략]', isError: false });
      expect(seen.map((s) => s.method)).toEqual([
        'initialize',
        'notifications/initialized',
        'tools/list',
        'tools/list',
        'tools/call',
      ]);
      // After initialize every request carries the session and the protocol version.
      expect(seen[0]?.session).toBeUndefined();
      const issued = seen[1]?.session;
      expect(issued).toMatch(/^s\d+$/);
      expect(seen.slice(1).every((s) => s.session === issued && s.protocol === '2025-06-18')).toBe(
        true,
      );
    });
  }

  it('starts a new session once when the server forgot the old one', async () => {
    const client = new McpClient(policy());
    await client.listTools(signal());
    sessions.clear();
    expect((await client.callTool('search', { q: 'a' }, signal())).text).toContain('결과: a');
    expect(seen.filter((s) => s.method === 'initialize')).toHaveLength(2);
  });

  it('sends the token from the named environment variable, never otherwise', async () => {
    const secure = policy({ url: `${base}/secure`, apiKeyEnv: 'JIRA_TOKEN' });
    await expect(new McpClient(secure, { env: {} }).listTools(signal())).rejects.toThrow(
      'HTTP 401',
    );
    const tools = await new McpClient(secure, { env: { JIRA_TOKEN: 's3cret' } }).listTools(
      signal(),
    );
    expect(tools).toHaveLength(2);
    expect(seen.some((s) => s.auth === 'Bearer s3cret')).toBe(true);
  });

  it('refuses redirects and reports a server that is not there', async () => {
    await expect(
      new McpClient(policy({ url: `${base}/moved` })).listTools(signal()),
    ).rejects.toThrow('연결하지 못했습니다');
    const down = await connectMcpServers(
      [policy({ name: 'down', url: 'http://127.0.0.1:9/mcp' })],
      {
        waitMs: 2_000,
      },
    );
    expect(down.tools).toEqual([]);
    expect(down.status[0]?.error).toBeTruthy();
  });

  it('makes Blackbear tools of the allowed ones, marked as the server’s', async () => {
    const { tools, status } = await connectMcpServers([
      policy({ tools: ['search'], category: 'read' }),
    ]);
    expect(status[0]).toMatchObject({ name: 'jira', tools: ['search'], error: null });
    expect(tools.map((t) => t.spec.name)).toEqual(['mcp__jira__search']);
    const tool = tools[0];
    if (!tool) throw new Error('no tool');
    expect(tool).toMatchObject({ trust: 'mcp', category: 'read', capabilities: ['mcp.call'] });
    expect(tool.spec.description).toContain('MCP 서버 jira');
    expect(await tool.execute({ q: 'x' }, ctx())).toContain('결과: x');
    const all = await connectMcpServers([policy()]);
    const create = all.tools.find((t) => t.spec.name === 'mcp__jira__create_issue');
    expect(await create?.execute({}, ctx())).toBe('MCP 도구가 오류를 알렸습니다: 권한 없음');
  });

  it('reads event streams and result parts', () => {
    expect(parseSseMessages('data: {"a":1}\n\n: note\n\ndata: {"b":\ndata: 2}\n\n')).toEqual([
      { a: 1 },
      { b: 2 },
    ]);
    expect(resultText({ structuredContent: { n: 1 } })).toBe('{"n":1}');
    expect(
      resultText({ content: [{ type: 'resource', resource: { uri: 'file:///a', text: '본문' } }] }),
    ).toBe('본문');
    expect(resultText({ content: [{ type: 'text', text: 'x'.repeat(100_010) }] })).toContain(
      '10자 생략',
    );
  });
});
