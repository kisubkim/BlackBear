// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { mcpToolName } from '@blackbear/policy';
import type { McpServerPolicy } from '@blackbear/policy';
import { StdioTransport } from './exec/mcp-stdio.js';
import { HttpTransport, MCP_PROTOCOL_VERSION, McpError, isObject } from './mcp-transport.js';
import type { McpTransport, McpTransportDeps } from './mcp-transport.js';
import type { Tool, ToolRegistry } from './tools.js';

export { MCP_PROTOCOL_VERSION, McpError, parseSseMessages } from './mcp-transport.js';

/**
 * MCP client (ADR 0035, 0037), only what Blackbear needs: initialize,
 * tools/list·call, resources/list·read and prompts/list·get, over Streamable
 * HTTP or a local process (stdio). Requests from the server are answered
 * "not supported" (ping excepted): it cannot make Blackbear do anything.
 */

/** What a tool call or a resource gives back to the model at most. */
const MAX_RESULT_CHARS = 100_000;
const MAX_DESCRIPTION = 1_000;
const MAX_PAGES = 10;

export interface McpToolInfo {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface McpResourceInfo {
  uri: string;
  name: string;
  description: string;
  mimeType: string | null;
}

export interface McpPromptInfo {
  name: string;
  description: string;
  arguments: { name: string; description: string; required: boolean }[];
}

export interface McpClientDeps extends McpTransportDeps {
  version?: string;
  /** Test hook: the transport to use instead of HTTP or a process. */
  transport?: McpTransport;
}

function transportFor(server: McpServerPolicy, deps: McpClientDeps): McpTransport {
  if (deps.transport) return deps.transport;
  if (server.stdio) {
    return new StdioTransport(server.stdio, server.timeoutMs, deps.env ? { env: deps.env } : {});
  }
  if (server.url === null) throw new McpError('서버 주소가 없습니다');
  return new HttpTransport({ ...server, url: server.url }, deps);
}

export class McpClient {
  private readonly transport: McpTransport;
  private readonly version: string;
  private ready: Promise<void> | undefined;
  private nextId = 1;
  /** What the server said it offers, from `initialize`. */
  capabilities: { tools: boolean; resources: boolean; prompts: boolean } = {
    tools: true,
    resources: false,
    prompts: false,
  };

  constructor(
    readonly server: McpServerPolicy,
    deps: McpClientDeps = {},
  ) {
    this.transport = transportFor(server, deps);
    this.version = deps.version ?? '0.0.0';
  }

  private async request(
    method: string,
    params: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<unknown> {
    const answer = await this.transport.request(
      { jsonrpc: '2.0', id: this.nextId++, method, params },
      signal,
    );
    if (answer.error) throw new McpError(answer.error.message ?? 'MCP 오류', answer.error.code);
    return answer.result;
  }

  private async initialize(signal: AbortSignal): Promise<void> {
    this.transport.reset();
    const result = await this.request(
      'initialize',
      {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: 'blackbear', version: this.version },
      },
      signal,
    );
    const caps = isObject(result) && isObject(result['capabilities']) ? result['capabilities'] : {};
    this.capabilities = {
      // Servers that leave capabilities out are asked for tools anyway.
      tools: caps['tools'] !== undefined || Object.keys(caps).length === 0,
      resources: isObject(caps['resources']),
      prompts: isObject(caps['prompts']),
    };
    this.transport.initialized();
    await this.transport.notify({ jsonrpc: '2.0', method: 'notifications/initialized' }, signal);
  }

  private ensureReady(signal: AbortSignal): Promise<void> {
    this.ready ??= this.initialize(signal).catch((error: unknown) => {
      this.ready = undefined;
      throw error;
    });
    return this.ready;
  }

  /** A request in the session; a lost HTTP session (404) is started again once. */
  private async call(
    method: string,
    params: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<unknown> {
    await this.ensureReady(signal);
    try {
      return await this.request(method, params, signal);
    } catch (error) {
      if (!(error instanceof McpError) || error.code !== 404 || !this.transport.restartable) {
        throw error;
      }
      this.ready = undefined;
      await this.ensureReady(signal);
      return this.request(method, params, signal);
    }
  }

  /** Starts the session (and the process of a stdio server). */
  async connect(signal: AbortSignal): Promise<void> {
    await this.ensureReady(signal);
  }

  private async pages<T>(
    method: string,
    key: string,
    signal: AbortSignal,
    map: (item: Record<string, unknown>) => T | null,
  ): Promise<T[]> {
    const out: T[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < MAX_PAGES; page++) {
      const result = await this.call(method, cursor ? { cursor } : {}, signal);
      const list = isObject(result) && Array.isArray(result[key]) ? result[key] : [];
      for (const item of list) {
        const v = isObject(item) ? map(item) : null;
        if (v !== null) out.push(v);
      }
      cursor =
        isObject(result) && typeof result['nextCursor'] === 'string'
          ? result['nextCursor']
          : undefined;
      if (!cursor) break;
    }
    return out;
  }

  listTools(signal: AbortSignal): Promise<McpToolInfo[]> {
    return this.pages('tools/list', 'tools', signal, (t) =>
      typeof t['name'] === 'string'
        ? {
            name: t['name'],
            description: typeof t['description'] === 'string' ? t['description'] : '',
            inputSchema: isObject(t['inputSchema']) ? t['inputSchema'] : { type: 'object' },
          }
        : null,
    );
  }

  listResources(signal: AbortSignal): Promise<McpResourceInfo[]> {
    return this.pages('resources/list', 'resources', signal, (r) =>
      typeof r['uri'] === 'string'
        ? {
            uri: r['uri'],
            name: typeof r['name'] === 'string' ? r['name'] : r['uri'],
            description: typeof r['description'] === 'string' ? r['description'] : '',
            mimeType: typeof r['mimeType'] === 'string' ? r['mimeType'] : null,
          }
        : null,
    );
  }

  listPrompts(signal: AbortSignal): Promise<McpPromptInfo[]> {
    return this.pages('prompts/list', 'prompts', signal, (p) =>
      typeof p['name'] === 'string'
        ? {
            name: p['name'],
            description: typeof p['description'] === 'string' ? p['description'] : '',
            arguments: (Array.isArray(p['arguments']) ? p['arguments'] : [])
              .filter(isObject)
              .filter((a) => typeof a['name'] === 'string')
              .map((a) => ({
                name: String(a['name']),
                description: typeof a['description'] === 'string' ? a['description'] : '',
                required: a['required'] === true,
              })),
          }
        : null,
    );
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

  /** A resource's text parts (other parts named only). */
  async readResource(uri: string, signal: AbortSignal): Promise<string> {
    const result = await this.call('resources/read', { uri }, signal);
    const contents =
      isObject(result) && Array.isArray(result['contents']) ? result['contents'] : [];
    const parts = contents
      .filter(isObject)
      .map((c) =>
        typeof c['text'] === 'string'
          ? c['text']
          : `[${typeof c['mimeType'] === 'string' ? c['mimeType'] : '이진'} 내용은 생략: ${String(c['uri'] ?? uri)}]`,
      );
    return limit(parts.join('\n'));
  }

  /** A prompt's messages as text (the person's part and the assistant's part, in order). */
  async getPrompt(
    name: string,
    args: Record<string, string>,
    signal: AbortSignal,
  ): Promise<{ role: string; text: string }[]> {
    const result = await this.call('prompts/get', { name, arguments: args }, signal);
    const messages =
      isObject(result) && Array.isArray(result['messages']) ? result['messages'] : [];
    return messages.filter(isObject).map((m) => {
      const c = isObject(m['content']) ? m['content'] : {};
      const text =
        c['type'] === 'text' && typeof c['text'] === 'string'
          ? c['text']
          : c['type'] === 'resource' &&
              isObject(c['resource']) &&
              typeof c['resource']['text'] === 'string'
            ? c['resource']['text']
            : `[${String(c['type'] ?? '알 수 없는')} 내용은 생략]`;
      return { role: m['role'] === 'assistant' ? 'assistant' : 'user', text };
    });
  }

  close(): void {
    this.ready = undefined;
    this.transport.close();
  }
}

function limit(text: string): string {
  return text.length > MAX_RESULT_CHARS
    ? `${text.slice(0, MAX_RESULT_CHARS)}\n…(${text.length - MAX_RESULT_CHARS}자 생략)`
    : text;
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
  return limit(parts.join('\n'));
}

const marked = (server: string, text: string) =>
  `[MCP 서버 ${server} · 설명은 그 서버가 준 것] ${text}`.slice(0, MAX_DESCRIPTION);

const failure = (server: string, error: unknown) =>
  `MCP 서버 ${server}에 요청하지 못했습니다: ${error instanceof Error ? error.message : String(error)}`;

/**
 * A Blackbear tool for one MCP tool. Its description comes from the server
 * and is marked as such; the server's category sets modes and approvals.
 */
export function mcpTool(client: McpClient, info: McpToolInfo): Tool {
  const server = client.server;
  return {
    spec: {
      name: mcpToolName(server.name, info.name),
      description: marked(server.name, info.description),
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
        return failure(server.name, error);
      }
    },
  };
}

/**
 * The two resource tools of a server that offers resources (ADR 0037):
 * listing and reading only, so they are "read" whatever the server's
 * category; what they give is the server's text, marked as such.
 */
export function mcpResourceTools(client: McpClient): Tool[] {
  const server = client.server;
  const list: Tool = {
    spec: {
      name: mcpToolName(server.name, 'resources_list'),
      description: `MCP 서버 ${server.name}의 자료(resources) 목록: uri, 이름, 설명. 읽으려면 ${mcpToolName(server.name, 'resource_read')}에 uri를 줍니다.`,
      parameters: { type: 'object', properties: {}, additionalProperties: false },
    },
    trust: 'mcp',
    category: 'read',
    capabilities: ['mcp.call'],
    summarize: () => `${server.name} · 자료 목록`,
    async execute(_args, ctx) {
      try {
        const items = await client.listResources(ctx.signal);
        return limit(
          JSON.stringify(
            items.slice(0, 500).map((r) => ({
              uri: r.uri,
              name: r.name,
              ...(r.description ? { description: r.description.slice(0, 300) } : {}),
              ...(r.mimeType ? { mimeType: r.mimeType } : {}),
            })),
          ),
        );
      } catch (error) {
        if (ctx.signal.aborted) throw error;
        return failure(server.name, error);
      }
    },
  };
  const read: Tool = {
    spec: {
      name: mcpToolName(server.name, 'resource_read'),
      description: `MCP 서버 ${server.name}의 자료 하나를 읽습니다(텍스트). uri는 ${mcpToolName(server.name, 'resources_list')}에서 받은 것.`,
      parameters: {
        type: 'object',
        properties: { uri: { type: 'string', description: '자료의 uri' } },
        required: ['uri'],
        additionalProperties: false,
      },
    },
    trust: 'mcp',
    category: 'read',
    capabilities: ['mcp.call'],
    summarize: (args) =>
      `${server.name} · ${isObject(args) && typeof args['uri'] === 'string' ? args['uri'].slice(0, 80) : '자료'}`,
    async execute(args, ctx) {
      const uri = isObject(args) && typeof args['uri'] === 'string' ? args['uri'] : '';
      if (uri === '') return '오류: uri가 필요합니다.';
      try {
        return await client.readResource(uri, ctx.signal);
      } catch (error) {
        if (ctx.signal.aborted) throw error;
        return failure(server.name, error);
      }
    },
  };
  return [list, read];
}

export interface McpServerStatus {
  name: string;
  /** "https://..." or the command of a stdio server. */
  url: string;
  kind: 'http' | 'stdio';
  category: string;
  description: string | null;
  /** Tool names as the server lists them (only the allowed ones). */
  tools: string[];
  /** Whether the server offers resources and prompts. */
  resources: boolean;
  prompts: boolean;
  /** Why it could not be reached, or null. */
  error: string | null;
}

const errorText = (error: unknown): string =>
  error instanceof McpError
    ? error.message
    : error instanceof Error && error.name === 'TimeoutError'
      ? '시간 안에 답하지 않았습니다'
      : '연결하지 못했습니다';

interface Connected {
  client: McpClient;
  status: McpServerStatus;
  tools: Tool[];
}

/**
 * The MCP servers of one session: connects to all at once (each within
 * `waitMs`), keeps their tools in the registry, connects again on request
 * (/mcp reconnect) and ends the processes of stdio servers at close.
 */
export class McpManager {
  private readonly servers = new Map<string, Connected>();

  constructor(
    private readonly policies: readonly McpServerPolicy[],
    private readonly deps: McpClientDeps & { waitMs?: number } = {},
  ) {}

  private async connectOne(server: McpServerPolicy): Promise<Connected> {
    const client = new McpClient(server, this.deps);
    const status: McpServerStatus = {
      name: server.name,
      url: server.url ?? [server.stdio?.command ?? '', ...(server.stdio?.args ?? [])].join(' '),
      kind: server.stdio ? 'stdio' : 'http',
      category: server.category,
      description: server.description,
      tools: [],
      resources: false,
      prompts: false,
      error: null,
    };
    try {
      const signal = AbortSignal.timeout(this.deps.waitMs ?? 5_000);
      await client.connect(signal);
      const listed = client.capabilities.tools ? await client.listTools(signal) : [];
      const allowed = listed.filter((t) => server.tools === null || server.tools.includes(t.name));
      const tools = allowed.map((t) => mcpTool(client, t));
      if (client.capabilities.resources) tools.push(...mcpResourceTools(client));
      return {
        client,
        tools,
        status: {
          ...status,
          tools: allowed.map((t) => t.name),
          resources: client.capabilities.resources,
          prompts: client.capabilities.prompts,
        },
      };
    } catch (error) {
      client.close();
      return { client, tools: [], status: { ...status, error: errorText(error) } };
    }
  }

  private register(registry: ToolRegistry | null, entry: Connected): void {
    if (!registry) return;
    for (const tool of entry.tools) {
      // Two tools whose names come out the same: the first one stays.
      if (!registry.get(tool.spec.name)) registry.register(tool);
    }
  }

  /** Connects every server and puts their tools in `registry`. */
  async connectAll(registry: ToolRegistry | null): Promise<McpServerStatus[]> {
    const entries = await Promise.all(this.policies.map((s) => this.connectOne(s)));
    for (const e of entries) {
      this.servers.set(e.status.name, e);
      this.register(registry, e);
    }
    return this.status();
  }

  /**
   * Connects again: the named server, or every server that is not connected.
   * Its tools are replaced in `registry`.
   */
  async reconnect(registry: ToolRegistry | null, name?: string): Promise<McpServerStatus[]> {
    const targets = this.policies.filter((s) =>
      name !== undefined ? s.name === name : this.servers.get(s.name)?.status.error !== null,
    );
    if (name !== undefined && targets.length === 0) {
      throw new McpError(`정책에 없는 MCP 서버입니다: ${name}`);
    }
    await Promise.all(
      targets.map(async (s) => {
        const old = this.servers.get(s.name);
        if (old) {
          old.client.close();
          for (const t of old.tools) registry?.unregister(t.spec.name);
        }
        const e = await this.connectOne(s);
        this.servers.set(s.name, e);
        this.register(registry, e);
      }),
    );
    return this.status();
  }

  status(): McpServerStatus[] {
    return this.policies
      .map((s) => this.servers.get(s.name)?.status)
      .filter((s): s is McpServerStatus => s !== undefined);
  }

  /** Every tool of the connected servers (for a registry made elsewhere). */
  tools(): Tool[] {
    return [...this.servers.values()].flatMap((e) => e.tools);
  }

  private client(name: string): McpClient {
    const e = this.servers.get(name);
    if (!e) throw new McpError(`정책에 없는 MCP 서버입니다: ${name}`);
    if (e.status.error !== null) throw new McpError(`연결되지 않은 서버입니다: ${e.status.error}`);
    return e.client;
  }

  /** The prompts of one server, or of every connected server that has them. */
  async prompts(
    signal: AbortSignal,
    name?: string,
  ): Promise<{ server: string; prompts: McpPromptInfo[]; error: string | null }[]> {
    const names =
      name !== undefined
        ? [name]
        : [...this.servers.values()].filter((e) => e.status.prompts).map((e) => e.status.name);
    return Promise.all(
      names.map(async (n) => {
        try {
          return { server: n, prompts: await this.client(n).listPrompts(signal), error: null };
        } catch (error) {
          return { server: n, prompts: [], error: errorText(error) };
        }
      }),
    );
  }

  /** A prompt's text to send as the person's message. */
  async promptText(
    server: string,
    prompt: string,
    args: Record<string, string>,
    signal: AbortSignal,
  ): Promise<string> {
    const messages = await this.client(server).getPrompt(prompt, args, signal);
    return messages
      .map((m) => (m.role === 'assistant' ? `(예시 답변)\n${m.text}` : m.text))
      .join('\n\n')
      .trim();
  }

  close(): void {
    for (const e of this.servers.values()) e.client.close();
  }
}
