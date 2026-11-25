// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import type { McpServerPolicy } from '@blackbear/policy';

/**
 * How an MCP client reaches its server (ADR 0035, 0037): Streamable HTTP
 * (here) or a local process over stdio (exec/mcp-stdio.ts). Both carry the
 * same JSON-RPC 2.0 messages.
 */

export const MCP_PROTOCOL_VERSION = '2025-06-18';
export const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;

export class McpError extends Error {
  constructor(
    message: string,
    readonly code?: number,
  ) {
    super(message);
    this.name = 'McpError';
  }
}

export interface JsonRpcResponse {
  jsonrpc?: string;
  id?: number | string | null;
  result?: unknown;
  error?: { code?: number; message?: string };
}

export interface McpTransport {
  /** Sends a request; resolves with the response carrying its id. */
  request(
    message: Record<string, unknown> & { id: number },
    signal: AbortSignal,
  ): Promise<JsonRpcResponse>;
  /** Sends a notification (no answer). */
  notify(message: Record<string, unknown>, signal: AbortSignal): Promise<void>;
  /** After `initialize`: later requests carry the protocol version (HTTP). */
  initialized(): void;
  /** Before a new `initialize`: forgets the old session. */
  reset(): void;
  close(): void;
  /** Whether a lost session (HTTP 404) may be started again with the same transport. */
  readonly restartable: boolean;
}

export interface McpTransportDeps {
  fetch?: typeof fetch;
  env?: Readonly<Record<string, string | undefined>>;
}

export const isObject = (v: unknown): v is Record<string, unknown> =>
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

/**
 * Streamable HTTP: every message is a POST to the one endpoint; the answer
 * is JSON or a short event stream. Redirects are refused and answers are
 * size-limited, like the web tools.
 */
export class HttpTransport implements McpTransport {
  readonly restartable = true;
  private readonly fetchImpl: typeof fetch;
  private readonly env: Readonly<Record<string, string | undefined>>;
  private sessionId: string | undefined;
  private ready = false;

  constructor(
    private readonly server: McpServerPolicy & { url: string },
    deps: McpTransportDeps = {},
  ) {
    this.fetchImpl = deps.fetch ?? fetch;
    this.env = deps.env ?? process.env;
  }

  private headers(): Record<string, string> {
    const h: Record<string, string> = {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    };
    if (this.ready) h['mcp-protocol-version'] = MCP_PROTOCOL_VERSION;
    if (this.sessionId) h['mcp-session-id'] = this.sessionId;
    const key = this.server.apiKeyEnv ? this.env[this.server.apiKeyEnv] : undefined;
    if (key) h['authorization'] = `Bearer ${key}`;
    return h;
  }

  private async post(body: Record<string, unknown>, signal: AbortSignal): Promise<Response> {
    const timeout = AbortSignal.timeout(this.server.timeoutMs);
    try {
      return await this.fetchImpl(this.server.url, {
        method: 'POST',
        headers: this.headers(),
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

  async request(
    message: Record<string, unknown> & { id: number },
    signal: AbortSignal,
  ): Promise<JsonRpcResponse> {
    const response = await this.post(message, signal);
    if (!response.ok) {
      await response.body?.cancel();
      // A lost session is 404 only when there was one.
      throw new McpError(`HTTP ${response.status}`, this.sessionId ? response.status : undefined);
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
      .find((m): m is JsonRpcResponse => isObject(m) && m['id'] === message.id);
    if (!answer) throw new McpError('서버의 답에 요청에 맞는 응답이 없습니다');
    return answer;
  }

  async notify(message: Record<string, unknown>, signal: AbortSignal): Promise<void> {
    const response = await this.post(message, signal);
    await response.body?.cancel();
  }

  initialized(): void {
    this.ready = true;
  }

  reset(): void {
    this.sessionId = undefined;
    this.ready = false;
  }

  close(): void {
    this.reset();
  }
}
