// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { mcpToolName } from '@blackbear/policy';
import type { McpServerPolicy } from '@blackbear/policy';
import type { Tool } from './tools.js';

/**
 * MCP client over Streamable HTTP (ADR 0035), only what Blackbear needs:
 * initialize, tools/list and tools/call. JSON-RPC 2.0 POSTs to the server's
 * one endpoint; the answer is JSON or a short server-sent event stream.
 * Redirects are refused and answers are size-limited, like the web tools.
 */

export const MCP_PROTOCOL_VERSION = '2025-06-18';
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
/** What a tool call gives back to the model at most. */
const MAX_RESULT_CHARS = 100_000;
const MAX_DESCRIPTION = 1_000;
const MAX_PAGES = 10;

export interface McpToolInfo {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export class McpError extends Error {
  constructor(
    message: string,
    readonly code?: number,
  ) {
    super(message);
    this.name = 'McpError';
  }
}

interface JsonRpcResponse {
  jsonrpc?: string;
  id?: number | string | null;
  result?: unknown;
  error?: { code?: number; message?: string };
}

export interface McpClientDeps {
  fetch?: typeof fetch;
  env?: Readonly<Record<string, string | undefined>>;
  version?: string;
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** Reads a body up to `max` bytes; more is an error, not a silent cut. */
async function readLimited(response: Response, max: number): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > max) {
      await reader.cancel();
      throw new McpError(`응답이 너무 큽니다(${Math.round(max / 1024 / 1024)}MB 넘음)`);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** The JSON-RPC messages of a server-sent event stream (`data:` lines per event). */
export function parseSseMessages(text: string): unknown[] {
  const out: unknown[] = [];
  for (const block of text.split(/\r?\n\r?\n/)) {
    const data = block
      .split(/\r?\n/)
      .filter((l) => l.startsWith('data:'))
      .map((l) => l.slice(5).replace(/^ /, ''))
      .join('\n');
    if (data.trim() === '') continue;
    try {
      out.push(JSON.parse(data) as unknown);
    } catch {
      // A non-JSON event (a comment or keep-alive) is skipped.
    }
  }
  return out;
}

export class McpClient {
  private readonly fetchImpl: typeof fetch;
  private readonly env: Readonly<Record<string, string | undefined>>;
  private readonly version: string;
  private sessionId: string | undefined;
  private ready: Promise<void> | undefined;
  private nextId = 1;

  constructor(
    readonly server: McpServerPolicy,
    deps: McpClientDeps = {},
  ) {
    this.fetchImpl = deps.fetch ?? fetch;
    this.env = deps.env ?? process.env;
    this.version = deps.version ?? '0.0.0';
  }

  private headers(initialized: boolean): Record<string, string> {
    const h: Record<string, string> = {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    };
    if (initialized) h['mcp-protocol-version'] = MCP_PROTOCOL_VERSION;
    if (this.sessionId) h['mcp-session-id'] = this.sessionId;
    const key = this.server.apiKeyEnv ? this.env[this.server.apiKeyEnv] : undefined;
    if (key) h['authorization'] = `Bearer ${key}`;
    return h;
  }

  private async post(
    body: Record<string, unknown>,
    signal: AbortSignal,
    initialized: boolean,
  ): Promise<Response> {
    const timeout = AbortSignal.timeout(this.server.timeoutMs);
    try {
      return await this.fetchImpl(this.server.url, {
        method: 'POST',
        headers: this.headers(initialized),
        body: JSON.stringify(body),
        signal: AbortSignal.any([signal, timeout]),
        // Never followed: the admin named this address, not another.
        redirect: 'error',
      });
    } catch (error) {
      if (signal.aborted) throw error;
      throw new McpError(timeout.aborted ? '시간 안에 답하지 않았습니다' : '연결하지 못했습니다');
    }
  }

  /** One request and its response (from JSON or the event stream). */
  private async request(
    method: string,
    params: Record<string, unknown>,
    signal: AbortSignal,
    initialized = true,
  ): Promise<unknown> {
    const id = this.nextId++;
    const response = await this.post({ jsonrpc: '2.0', id, method, params }, signal, initialized);
    if (!response.ok) {
      await response.body?.cancel();
      throw new McpError(`HTTP ${response.status}`, response.status);
    }
    const session = response.headers.get('mcp-session-id');
    if (session) this.sessionId = session;
    const type = response.headers.get('content-type') ?? '';
    const text = await readLimited(response, MAX_RESPONSE_BYTES);
    const messages = type.includes('text/event-stream')
      ? parseSseMessages(text)
      : [JSON.parse(text) as unknown];
    const answer = messages
      .flatMap((m) => (Array.isArray(m) ? (m as unknown[]) : [m]))
      .find((m): m is JsonRpcResponse => isObject(m) && m['id'] === id);
    if (!answer) throw new McpError('서버의 답에 요청에 맞는 응답이 없습니다');
    if (answer.error) {
      throw new McpError(answer.error.message ?? 'MCP 오류', answer.error.code);
    }
    return answer.result;
  }

  private async initialize(signal: AbortSignal): Promise<void> {
    this.sessionId = undefined;
    await this.request(
      'initialize',
      {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: 'blackbear', version: this.version },
      },
      signal,
      false,
    );
    const note = await this.post(
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      signal,
      true,
    );
    await note.body?.cancel();
  }

  private ensureReady(signal: AbortSignal): Promise<void> {
    this.ready ??= this.initialize(signal).catch((error: unknown) => {
      this.ready = undefined;
      throw error;
    });
    return this.ready;
  }

  /** A request in the session; an expired session (404) is started again once. */
  private async call(
    method: string,
    params: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<unknown> {
    await this.ensureReady(signal);
    try {
      return await this.request(method, params, signal);
    } catch (error) {
      if (!(error instanceof McpError) || error.code !== 404 || !this.sessionId) throw error;
      this.ready = undefined;
      await this.ensureReady(signal);
      return this.request(method, params, signal);
    }
  }

  async listTools(signal: AbortSignal): Promise<McpToolInfo[]> {
    const tools: McpToolInfo[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < MAX_PAGES; page++) {
      const result = await this.call('tools/list', cursor ? { cursor } : {}, signal);
      const list = isObject(result) && Array.isArray(result['tools']) ? result['tools'] : [];
      for (const t of list) {
        if (!isObject(t) || typeof t['name'] !== 'string') continue;
        tools.push({
          name: t['name'],
          description: typeof t['description'] === 'string' ? t['description'] : '',
          inputSchema: isObject(t['inputSchema']) ? t['inputSchema'] : { type: 'object' },
        });
      }
      cursor =
        isObject(result) && typeof result['nextCursor'] === 'string'
          ? result['nextCursor']
          : undefined;
      if (!cursor) break;
    }
    return tools;
  }

  /** Calls a tool; the text for the model, and whether the server said it failed. */
  async callTool(
    name: string,
    args: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<{ text: string; isError: boolean }> {
    const result = await this.call('tools/call', { name, arguments: args }, signal);
    return { text: resultText(result), isError: isObject(result) && result['isError'] === true };
  }
}

/** The text of a tool result: text parts as they are, other parts named only. */
export function resultText(result: unknown): string {
  if (!isObject(result)) return '';
  const parts: string[] = [];
  const content = Array.isArray(result['content']) ? result['content'] : [];
  for (const c of content) {
    if (!isObject(c)) continue;
    if (c['type'] === 'text' && typeof c['text'] === 'string') parts.push(c['text']);
    else if (c['type'] === 'resource' && isObject(c['resource'])) {
      const r = c['resource'];
      parts.push(typeof r['text'] === 'string' ? r['text'] : `[자료: ${String(r['uri'] ?? '')}]`);
    } else if (c['type'] === 'resource_link') parts.push(`[링크: ${String(c['uri'] ?? '')}]`);
    else parts.push(`[${String(c['type'] ?? '알 수 없는')} 내용은 생략]`);
  }
  if (parts.length === 0 && result['structuredContent'] !== undefined) {
    parts.push(JSON.stringify(result['structuredContent']));
  }
  const text = parts.join('\n');
  return text.length > MAX_RESULT_CHARS
    ? `${text.slice(0, MAX_RESULT_CHARS)}\n…(${text.length - MAX_RESULT_CHARS}자 생략)`
    : text;
}

/**
 * A Blackbear tool for one MCP tool. Its description comes from the server
 * and is marked as such; the server's category sets modes and approvals.
 */
export function mcpTool(client: McpClient, info: McpToolInfo): Tool {
  const server = client.server;
  const description = `[MCP 서버 ${server.name}의 도구 · 설명은 그 서버가 준 것] ${info.description}`;
  return {
    spec: {
      name: mcpToolName(server.name, info.name),
      description: description.slice(0, MAX_DESCRIPTION),
      parameters:
        info.inputSchema['type'] === 'object'
          ? info.inputSchema
          : { type: 'object', properties: {} },
    },
    trust: 'mcp',
    category: server.category,
    capabilities: ['mcp.call'],
    summarize: () => `${server.name} · ${info.name}`,
    async execute(args, ctx) {
      const input = isObject(args) ? args : {};
      try {
        const { text, isError } = await client.callTool(info.name, input, ctx.signal);
        return isError ? `MCP 도구가 오류를 알렸습니다: ${text}` : text;
      } catch (error) {
        if (ctx.signal.aborted) throw error;
        return `MCP 서버 ${server.name}에 요청하지 못했습니다: ${error instanceof Error ? error.message : String(error)}`;
      }
    },
  };
}

export interface McpServerStatus {
  name: string;
  url: string;
  category: string;
  description: string | null;
  /** Tool names as the server lists them (only the allowed ones). */
  tools: string[];
  /** Why it could not be reached, or null. */
  error: string | null;
}

/**
 * Connects to every server of the policy at once (each within `waitMs`) and
 * makes their allowed tools. A server that does not answer is reported and
 * left out; Blackbear starts anyway.
 */
export async function connectMcpServers(
  servers: readonly McpServerPolicy[],
  deps: McpClientDeps & { waitMs?: number; signal?: AbortSignal } = {},
): Promise<{ tools: Tool[]; status: McpServerStatus[] }> {
  const results = await Promise.all(
    servers.map(async (server) => {
      const client = new McpClient(server, deps);
      const base = {
        name: server.name,
        url: server.url,
        category: server.category,
        description: server.description,
      };
      try {
        const signal = AbortSignal.any([
          deps.signal ?? new AbortController().signal,
          AbortSignal.timeout(deps.waitMs ?? 5_000),
        ]);
        const listed = await client.listTools(signal);
        const allowed = listed.filter(
          (t) => server.tools === null || server.tools.includes(t.name),
        );
        return {
          tools: allowed.map((t) => mcpTool(client, t)),
          status: { ...base, tools: allowed.map((t) => t.name), error: null },
        };
      } catch (error) {
        const message =
          error instanceof McpError
            ? error.message
            : error instanceof Error && error.name === 'TimeoutError'
              ? '시간 안에 답하지 않았습니다'
              : '연결하지 못했습니다';
        return { tools: [], status: { ...base, tools: [], error: message } };
      }
    }),
  );
  // Two tools whose names come out the same: the first one stays.
  const seen = new Set<string>();
  const tools = results
    .flatMap((r) => r.tools)
    .filter((t) => !seen.has(t.spec.name) && seen.add(t.spec.name));
  return { tools, status: results.map((r) => r.status) };
}
