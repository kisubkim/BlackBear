// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { afterEach, describe, expect, it } from 'vitest';
import { BlackbearError, ErrorCode } from '@blackbear/shared';
import { sse, startFakeServer, textChunks } from './fake-openai-server.js';
import type { FakeServer, Handler } from './fake-openai-server.js';
import { OpenAICompatibleProvider, errorForStatus, serverErrorHint } from '@blackbear/providers';
import type { OpenAICompatibleOptions, ProviderChunk } from '@blackbear/providers';

let server: FakeServer | undefined;
afterEach(async () => {
  await server?.close();
  server = undefined;
});

function provider(
  baseUrl: string,
  overrides: Partial<OpenAICompatibleOptions> = {},
): OpenAICompatibleProvider {
  return new OpenAICompatibleProvider({
    baseUrl,
    model: 'test-model',
    timeoutMs: 2_000,
    stream: true,
    toolCalling: true,
    guard: () => undefined,
    ...overrides,
  });
}

async function collect(stream: AsyncIterable<ProviderChunk>): Promise<ProviderChunk[]> {
  const out: ProviderChunk[] = [];
  for await (const chunk of stream) out.push(chunk);
  return out;
}

const chat = { model: 'test-model', messages: [{ role: 'user' as const, content: 'hello' }] };

async function errorOf(promise: Promise<unknown>): Promise<BlackbearError> {
  try {
    await promise;
  } catch (err) {
    if (err instanceof BlackbearError) return err;
    throw err;
  }
  throw new Error('expected rejection');
}

describe('OpenAICompatibleProvider (against a local fake vLLM)', () => {
  it('lists models', async () => {
    server = await startFakeServer();
    expect(await provider(server.baseUrl).listModels()).toEqual([
      { id: 'test-model', ownedBy: 'vllm' },
    ]);
  });

  it('streams text and usage', async () => {
    server = await startFakeServer();
    const chunks = await collect(provider(server.baseUrl).streamChat(chat));
    const text = chunks.flatMap((c) => (c.type === 'text' ? [c.delta] : [])).join('');
    expect(text).toBe('vLLM says: hello');
    expect(chunks.at(-1)).toEqual({
      type: 'finish',
      reason: 'stop',
      usage: { promptTokens: 5, completionTokens: 3 },
    });
    expect(server.requests[0]?.body).toMatchObject({
      model: 'test-model',
      stream: true,
      // vLLM, Ollama and llama.cpp only report usage in a stream when asked.
      stream_options: { include_usage: true },
    });
  });

  it('sends pasted images as content parts', async () => {
    server = await startFakeServer();
    await collect(
      provider(server.baseUrl).streamChat({
        ...chat,
        messages: [
          { role: 'user', content: '이 화면', images: [{ mime: 'image/png', data: 'AAAA' }] },
        ],
      }),
    );
    expect(server.requests[0]?.body).toMatchObject({
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: '이 화면' },
            { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } },
          ],
        },
      ],
    });
  });

  it('supports non-streaming mode', async () => {
    server = await startFakeServer();
    const chunks = await collect(provider(server.baseUrl, { stream: false }).streamChat(chat));
    expect(chunks).toEqual([
      { type: 'text', delta: 'vLLM says: hello' },
      { type: 'finish', reason: 'stop' },
    ]);
    expect(server.requests[0]?.body).not.toHaveProperty('stream_options');
  });

  it('assembles tool calls split across chunks and sends tools only when enabled', async () => {
    const handler: Handler = (_req, res) =>
      sse(res, [
        {
          choices: [
            {
              delta: {
                tool_calls: [
                  { index: 0, id: 'call_1', function: { name: 'current_', arguments: '' } },
                ],
              },
            },
          ],
        },
        {
          choices: [
            {
              delta: {
                tool_calls: [{ index: 0, function: { name: 'time', arguments: '{"tz":' } }],
              },
            },
          ],
        },
        {
          choices: [
            {
              delta: { tool_calls: [{ index: 0, function: { arguments: '"UTC"}' } }] },
              finish_reason: 'tool_calls',
            },
          ],
        },
      ]);
    server = await startFakeServer(handler);
    const tools = [{ name: 'current_time', description: 't', parameters: { type: 'object' } }];
    const chunks = await collect(provider(server.baseUrl).streamChat({ ...chat, tools }));
    expect(chunks).toEqual([
      {
        type: 'tool_call',
        call: { id: 'call_1', name: 'current_time', arguments: '{"tz":"UTC"}' },
      },
      { type: 'finish', reason: 'tool_calls' },
    ]);
    expect(server.requests[0]?.body).toMatchObject({
      tools: [{ type: 'function', function: { name: 'current_time' } }],
    });

    await collect(provider(server.baseUrl, { toolCalling: false }).streamChat({ ...chat, tools }));
    expect(server.requests[1]?.body).not.toHaveProperty('tools');
  });

  it('sends reasoning_effort only when a level is set', async () => {
    server = await startFakeServer();
    await collect(provider(server.baseUrl).streamChat({ ...chat, reasoningEffort: 'high' }));
    await collect(provider(server.baseUrl).streamChat(chat));
    expect(server.requests[0]?.body).toMatchObject({ reasoning_effort: 'high' });
    expect(server.requests[1]?.body).not.toHaveProperty('reasoning_effort');
  });

  it('sends the API key only as a bearer header', async () => {
    server = await startFakeServer();
    await collect(provider(server.baseUrl, { apiKey: 'secret-key' }).streamChat(chat));
    expect(server.requests[0]?.headers['authorization']).toBe('Bearer secret-key');
  });

  it.each([
    [401, ErrorCode.ProviderUnauthorized],
    [403, ErrorCode.ProviderUnauthorized],
    [404, ErrorCode.ProviderNotFound],
    [400, ErrorCode.ProviderBadRequest],
    [429, ErrorCode.ProviderRateLimited],
    [500, ErrorCode.ProviderServerError],
    [503, ErrorCode.ProviderServerError],
    [418, ErrorCode.ProviderHttpError],
  ])('maps HTTP %i to %s without leaking the body', async (status, code) => {
    server = await startFakeServer((_req, res) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'echo of PROMPT-CONTENT' } }));
    });
    const error = await errorOf(collect(provider(server.baseUrl).streamChat(chat)));
    expect(error.code).toBe(code);
    expect(error.message).not.toContain('PROMPT-CONTENT');
    expect(error.details).toEqual({ status });
    expect(errorForStatus(status).code).toBe(code);
  });

  it('keeps the sanitized 4xx server message as a display-only hint', async () => {
    server = await startFakeServer((_req, res) => {
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          error: { message: 'model does not support tools (key Bearer abc123secret)' },
        }),
      );
    });
    const error = await errorOf(collect(provider(server.baseUrl).streamChat(chat)));
    expect(error.code).toBe(ErrorCode.ProviderBadRequest);
    expect(error.hint).toContain('does not support tools');
    expect(error.hint).not.toContain('abc123secret');
    expect(error.message).not.toContain('does not support tools');
    expect(serverErrorHint('x'.repeat(10))).toBeUndefined();
    expect(serverErrorHint(JSON.stringify({ detail: 'y'.repeat(1000) }))?.length).toBe(301);
  });

  it('never follows redirects', async () => {
    server = await startFakeServer((_req, res) => {
      res.writeHead(307, { location: 'https://api.openai.com/v1/chat/completions' });
      res.end();
    });
    let blocked = 0;
    const error = await errorOf(
      collect(provider(server.baseUrl, { onRedirectBlocked: () => blocked++ }).streamChat(chat)),
    );
    expect(error.code).toBe(ErrorCode.ProviderRedirectBlocked);
    expect(blocked).toBe(1);
    expect(server.requests).toHaveLength(1);
  });

  it('runs the policy guard before every request', async () => {
    server = await startFakeServer();
    const seen: string[] = [];
    const denied = new BlackbearError(ErrorCode.PolicyEndpointDenied, 'denied');
    const p = provider(server.baseUrl, {
      guard: (url) => {
        seen.push(url);
        throw denied;
      },
    });
    expect(await errorOf(collect(p.streamChat(chat)))).toBe(denied);
    expect(await errorOf(p.listModels())).toBe(denied);
    expect(seen).toEqual([`${server.baseUrl}/chat/completions`, `${server.baseUrl}/models`]);
    expect(server.requests).toHaveLength(0);
  });

  it('times out when the server stalls', async () => {
    server = await startFakeServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify(textChunks('first ')[0])}\n\n`);
      // ...then never sends anything else.
    });
    const error = await errorOf(
      collect(provider(server.baseUrl, { timeoutMs: 150 }).streamChat(chat)),
    );
    expect(error.code).toBe(ErrorCode.ProviderTimeout);
  });

  it('reports cancellation distinctly from timeout', async () => {
    server = await startFakeServer(() => undefined); // never answers
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 50);
    const error = await errorOf(
      collect(provider(server.baseUrl).streamChat(chat, controller.signal)),
    );
    expect(error.code).toBe(ErrorCode.ProviderCancelled);
  });

  it('maps connection failures to BB_PROVIDER_NETWORK', async () => {
    server = await startFakeServer();
    const url = server.baseUrl;
    await server.close();
    server = undefined;
    const error = await errorOf(provider(url).listModels());
    expect(error.code).toBe(ErrorCode.ProviderNetwork);
  });

  it('rejects malformed stream chunks', async () => {
    server = await startFakeServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end('data: {not json}\n\n');
    });
    const error = await errorOf(collect(provider(server.baseUrl).streamChat(chat)));
    expect(error.code).toBe(ErrorCode.ProviderBadResponse);
  });
});
