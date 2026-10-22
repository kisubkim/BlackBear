// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface RecordedRequest {
  method: string;
  url: string;
  headers: IncomingMessage['headers'];
  body: unknown;
}

export type Handler = (req: RecordedRequest, res: ServerResponse) => void;

export interface FakeServer {
  baseUrl: string;
  requests: RecordedRequest[];
  close(): Promise<void>;
}

/** Writes an OpenAI-style SSE stream, one JSON chunk per event. */
export function sse(res: ServerResponse, chunks: unknown[], { done = true } = {}): void {
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const chunk of chunks) res.write(`data: ${JSON.stringify(chunk)}\n\n`);
  if (done) res.write('data: [DONE]\n\n');
  res.end();
}

export function textChunks(text: string, model = 'test-model'): unknown[] {
  const parts = text.split(/(?<=\s)/);
  return [
    ...parts.map((content) => ({
      model,
      choices: [{ index: 0, delta: { content }, finish_reason: null }],
    })),
    {
      model,
      choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
      usage: { prompt_tokens: 5, completion_tokens: parts.length },
    },
  ];
}

/**
 * Minimal OpenAI-compatible server on 127.0.0.1 with a random port, standing in
 * for vLLM. Default routes: GET /v1/models and streaming POST /v1/chat/completions
 * that echoes the last user message.
 */
export async function startFakeServer(handler?: Handler): Promise<FakeServer> {
  const requests: RecordedRequest[] = [];
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      const recorded: RecordedRequest = {
        method: req.method ?? '',
        url: req.url ?? '',
        headers: req.headers,
        body: raw === '' ? undefined : (JSON.parse(raw) as unknown),
      };
      requests.push(recorded);
      (handler ?? defaultHandler)(recorded, res);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    requests,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

export const defaultHandler: Handler = (req, res) => {
  if (req.method === 'GET' && req.url === '/v1/models') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ object: 'list', data: [{ id: 'test-model', owned_by: 'vllm' }] }));
    return;
  }
  if (req.method === 'POST' && req.url === '/v1/chat/completions') {
    const body = req.body as { messages: { role: string; content: string }[]; stream?: boolean };
    const last = [...body.messages].reverse().find((m) => m.role === 'user');
    const answer = `vLLM says: ${last?.content ?? ''}`;
    if (body.stream === false) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          choices: [{ message: { role: 'assistant', content: answer }, finish_reason: 'stop' }],
        }),
      );
      return;
    }
    sse(res, textChunks(answer));
    return;
  }
  res.writeHead(404);
  res.end();
};
