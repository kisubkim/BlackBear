// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { BlackbearError, ErrorCode, scrubString, withDeadline } from '@blackbear/shared';
import { Logger } from '@blackbear/telemetry';
import type { DeadlineSignal } from '@blackbear/shared';
import type { ChatMessage, ToolCall } from './messages.js';
import type {
  ChatRequest,
  FinishReason,
  LlmProvider,
  ModelInfo,
  ProviderChunk,
  ToolCallingProbe,
  Usage,
} from './provider.js';
import { readSseData } from './sse.js';

export interface OpenAICompatibleOptions {
  /** e.g. `http://10.0.0.5:8000/v1` (the path that contains `/chat/completions`). */
  baseUrl: string;
  model: string;
  /** Non-streaming: whole request. Streaming: time to first byte and max idle gap between chunks. */
  timeoutMs: number;
  stream: boolean;
  toolCalling: boolean;
  apiKey?: string | undefined;
  /**
   * Policy check invoked with the full URL before every request. Must throw
   * (BB_POLICY_ENDPOINT_DENIED) when the URL is not allowed.
   */
  guard: (url: string) => void;
  /** Called when the server answers with a redirect, which is never followed. */
  onRedirectBlocked?: (status: number) => void;
  fetch?: typeof fetch;
  logger?: Logger;
  /** Display name for status lines. */
  name?: string;
}

type Json = Record<string, unknown>;

function asRecord(value: unknown): Json | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Json)
    : undefined;
}

function badResponse(what: string): BlackbearError {
  return new BlackbearError(
    ErrorCode.ProviderBadResponse,
    `서버 응답 형식이 올바르지 않습니다 (${what}).`,
  );
}

function mapFinish(reason: unknown): FinishReason {
  if (reason === 'stop' || reason === 'tool_calls' || reason === 'length') return reason;
  return 'other';
}

function mapUsage(value: unknown): Usage | undefined {
  const usage = asRecord(value);
  if (!usage) return undefined;
  const prompt = usage['prompt_tokens'];
  const completion = usage['completion_tokens'];
  if (typeof prompt !== 'number' || typeof completion !== 'number') return undefined;
  return { promptTokens: prompt, completionTokens: completion };
}

const HINT_MAX_BODY = 4 * 1024;
const HINT_MAX_CHARS = 300;

/**
 * Extracts the server's own error text (OpenAI `error.message`, or
 * `message`/`detail`) for display. It is scrubbed and truncated, and only
 * travels as BlackbearError.hint, which is never logged.
 */
export function serverErrorHint(body: string): string | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body.slice(0, HINT_MAX_BODY));
  } catch {
    return undefined;
  }
  const root = asRecord(parsed);
  const candidates = [
    asRecord(root?.['error'])?.['message'],
    root?.['error'],
    root?.['message'],
    root?.['detail'],
  ];
  const text = candidates.find((c): c is string => typeof c === 'string' && c.trim() !== '');
  if (text === undefined) return undefined;
  const clean = scrubString(text).replace(/\s+/g, ' ').trim();
  return clean.length > HINT_MAX_CHARS ? `${clean.slice(0, HINT_MAX_CHARS)}…` : clean;
}

/** Reads at most `max` characters of the body, then closes the connection. */
async function readPrefix(res: Response, max: number): Promise<string> {
  if (!res.body) return '';
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let out = '';
  try {
    while (out.length < max) {
      const { value, done } = await reader.read();
      if (done) break;
      out += decoder.decode(value, { stream: true });
    }
  } catch {
    // A broken error body only costs us the hint.
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  return out;
}

/** Maps an HTTP status to an error. The message never contains the response body; see `hint`. */
export function errorForStatus(status: number, hint?: string): BlackbearError {
  const base = statusError(status);
  if (hint === undefined) return base;
  return new BlackbearError(base.code, base.message, {
    details: base.details,
    retryable: base.retryable,
    hint,
  });
}

function statusError(status: number): BlackbearError {
  const details = { status };
  if (status === 401 || status === 403) {
    return new BlackbearError(
      ErrorCode.ProviderUnauthorized,
      `인증이 거부되었습니다 (HTTP ${status}). API 키 설정을 확인하세요.`,
      { details },
    );
  }
  if (status === 404) {
    return new BlackbearError(
      ErrorCode.ProviderNotFound,
      `경로 또는 모델을 찾을 수 없습니다 (HTTP 404). baseUrl과 모델 ID를 확인하세요.`,
      { details },
    );
  }
  if (status === 400 || status === 422) {
    return new BlackbearError(
      ErrorCode.ProviderBadRequest,
      `서버가 요청을 거부했습니다 (HTTP ${status}). 모델 ID, 컨텍스트 길이, tool calling 지원 여부를 확인하세요.`,
      { details },
    );
  }
  if (status === 408 || status === 504) {
    return new BlackbearError(ErrorCode.ProviderTimeout, `서버 시간 초과 (HTTP ${status}).`, {
      details,
      retryable: true,
    });
  }
  if (status === 429) {
    return new BlackbearError(ErrorCode.ProviderRateLimited, '요청이 너무 많습니다 (HTTP 429).', {
      details,
      retryable: true,
    });
  }
  if (status >= 500) {
    return new BlackbearError(ErrorCode.ProviderServerError, `LLM 서버 오류 (HTTP ${status}).`, {
      details,
      retryable: true,
    });
  }
  return new BlackbearError(ErrorCode.ProviderHttpError, `예상하지 못한 HTTP 상태 (${status}).`, {
    details,
  });
}

const CALL_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** Re-assembles streamed tool-call fragments, keyed by their `index`. */
class ToolCallAccumulator {
  private readonly calls = new Map<number, { id: string; name: string; arguments: string }>();

  add(fragments: unknown[]): void {
    for (const raw of fragments) {
      const fragment = asRecord(raw);
      if (!fragment) continue;
      const index = typeof fragment['index'] === 'number' ? fragment['index'] : this.calls.size;
      const entry = this.calls.get(index) ?? { id: '', name: '', arguments: '' };
      // Ids end up in audit logs: only short identifier-shaped ones are kept (ADR 0011).
      if (typeof fragment['id'] === 'string' && CALL_ID.test(fragment['id']))
        entry.id = fragment['id'];
      const fn = asRecord(fragment['function']);
      if (typeof fn?.['name'] === 'string') entry.name += fn['name'];
      if (typeof fn?.['arguments'] === 'string') entry.arguments += fn['arguments'];
      this.calls.set(index, entry);
    }
  }

  complete(): ToolCall[] {
    return [...this.calls.entries()]
      .sort(([a], [b]) => a - b)
      .filter(([, c]) => c.name !== '')
      .map(([index, c]) => ({
        id: c.id || `call_${index}`,
        name: c.name,
        arguments: c.arguments || '{}',
      }));
  }
}

function toWire(message: ChatMessage): Json {
  switch (message.role) {
    case 'system':
    case 'user':
      // Images go as OpenAI content parts; the server model must accept images.
      if (message.role === 'user' && message.images && message.images.length > 0) {
        return {
          role: 'user',
          content: [
            { type: 'text', text: message.content },
            ...message.images.map((i) => ({
              type: 'image_url',
              image_url: { url: `data:${i.mime};base64,${i.data}` },
            })),
          ],
        };
      }
      return { role: message.role, content: message.content };
    case 'assistant':
      if (message.toolCalls && message.toolCalls.length > 0) {
        return {
          role: 'assistant',
          content: message.content === '' ? null : message.content,
          tool_calls: message.toolCalls.map((c) => ({
            id: c.id,
            type: 'function',
            function: { name: c.name, arguments: c.arguments },
          })),
        };
      }
      return { role: 'assistant', content: message.content };
    case 'tool':
      return { role: 'tool', tool_call_id: message.toolCallId, content: message.content };
  }
}

/**
 * Provider for OpenAI-compatible Chat Completions servers (initial target:
 * self-hosted vLLM). Redirects are never followed, so a server cannot bounce
 * requests to a host outside the allowlist.
 */
export class OpenAICompatibleProvider implements LlmProvider {
  readonly id = 'openai-compatible';
  readonly label: string;
  readonly supportsTools: boolean;
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly logger: Logger;

  constructor(private readonly options: OpenAICompatibleOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.supportsTools = options.toolCalling;
    this.fetchImpl = options.fetch ?? globalThis.fetch;
    this.logger = options.logger ?? Logger.silent();
    this.label = `${options.name ?? 'openai-compatible'} @ ${this.baseUrl}`;
  }

  async listModels(signal?: AbortSignal): Promise<ModelInfo[]> {
    const deadline = withDeadline(signal, this.options.timeoutMs);
    try {
      const res = await this.send(
        `${this.baseUrl}/models`,
        { method: 'GET', headers: this.headers() },
        deadline,
      );
      const json = asRecord(await this.readJson(res));
      const data = json?.['data'];
      if (!Array.isArray(data)) throw badResponse('models.data');
      return data.flatMap((item) => {
        const model = asRecord(item);
        const id = model?.['id'];
        if (typeof id !== 'string') return [];
        const ownedBy = model?.['owned_by'];
        const contextLength = model?.['max_model_len'];
        return [
          {
            id,
            ...(typeof ownedBy === 'string' ? { ownedBy } : {}),
            ...(typeof contextLength === 'number' && contextLength > 0 ? { contextLength } : {}),
          },
        ];
      });
    } catch (err) {
      throw this.normalize(err, deadline);
    } finally {
      deadline.dispose();
    }
  }

  /**
   * Asks for one token with a dummy tool defined. Servers that cannot do tool
   * calling for this model answer 4xx (vLLM without --enable-auto-tool-choice,
   * an Ollama model without the tools capability); the 4xx is the answer, other
   * failures (network, timeout, 5xx) are thrown.
   */
  async probeToolCalling(model: string, signal?: AbortSignal): Promise<ToolCallingProbe> {
    const deadline = withDeadline(signal, this.options.timeoutMs);
    try {
      const body = {
        model,
        messages: [{ role: 'user', content: 'ping' }],
        max_tokens: 1,
        stream: false,
        tools: [
          {
            type: 'function',
            function: {
              name: 'ping',
              description: 'Connectivity check.',
              parameters: { type: 'object', properties: {} },
            },
          },
        ],
        tool_choice: 'auto',
      };
      const res = await this.send(
        `${this.baseUrl}/chat/completions`,
        { method: 'POST', headers: this.headers(), body: JSON.stringify(body) },
        deadline,
      );
      await res.body?.cancel().catch(() => undefined);
      return { supported: true };
    } catch (err) {
      const error = this.normalize(err, deadline);
      const status = error.details['status'];
      if (
        typeof status === 'number' &&
        status >= 400 &&
        status < 500 &&
        status !== 401 &&
        status !== 403
      ) {
        return error.hint === undefined
          ? { supported: false }
          : { supported: false, hint: error.hint };
      }
      throw error;
    } finally {
      deadline.dispose();
    }
  }

  async *streamChat(request: ChatRequest, signal?: AbortSignal): AsyncGenerator<ProviderChunk> {
    const deadline = withDeadline(signal, this.options.timeoutMs);
    const url = `${this.baseUrl}/chat/completions`;
    try {
      const res = await this.send(
        url,
        { method: 'POST', headers: this.headers(), body: JSON.stringify(this.buildBody(request)) },
        deadline,
      );
      if (!this.options.stream) {
        yield* this.fromCompletion(await this.readJson(res));
        return;
      }
      if (!res.body) throw badResponse('empty body');

      const calls = new ToolCallAccumulator();
      let finish: FinishReason = 'other';
      let usage: Usage | undefined;
      for await (const data of readSseData(res.body, deadline.touch)) {
        if (data.trim() === '[DONE]') break;
        let parsed: unknown;
        try {
          parsed = JSON.parse(data);
        } catch {
          throw badResponse('stream chunk JSON');
        }
        const chunk = asRecord(parsed);
        if (!chunk) throw badResponse('stream chunk');
        if (chunk['error'] !== undefined) {
          throw new BlackbearError(
            ErrorCode.ProviderServerError,
            '스트리밍 중 서버가 오류를 보고했습니다.',
          );
        }
        usage = mapUsage(chunk['usage']) ?? usage;
        const choices = chunk['choices'];
        const choice = Array.isArray(choices) ? asRecord(choices[0]) : undefined;
        if (!choice) continue;
        const delta = asRecord(choice['delta']);
        const content = delta?.['content'];
        if (typeof content === 'string' && content !== '') yield { type: 'text', delta: content };
        const toolCalls = delta?.['tool_calls'];
        if (Array.isArray(toolCalls)) calls.add(toolCalls);
        if (choice['finish_reason'] != null) finish = mapFinish(choice['finish_reason']);
      }
      for (const call of calls.complete()) yield { type: 'tool_call', call };
      yield usage ? { type: 'finish', reason: finish, usage } : { type: 'finish', reason: finish };
    } catch (err) {
      throw this.normalize(err, deadline);
    } finally {
      deadline.dispose();
    }
  }

  private buildBody(request: ChatRequest): Json {
    const body: Json = {
      model: request.model,
      messages: request.messages.map(toWire),
      stream: this.options.stream,
    };
    // vLLM, Ollama and llama.cpp report token usage in a stream only when asked;
    // it drives the token budget calibration (context-manager.ts).
    if (this.options.stream) body['stream_options'] = { include_usage: true };
    if (request.temperature !== undefined) body['temperature'] = request.temperature;
    if (request.maxTokens !== undefined) body['max_tokens'] = request.maxTokens;
    // A named level is the OpenAI field; a number (DeepSeek V4.1 on vLLM) goes to
    // the chat template, as the OpenAI field takes names only.
    if (typeof request.reasoningEffort === 'number') {
      body['chat_template_kwargs'] = { reasoning_effort: request.reasoningEffort };
    } else if (request.reasoningEffort !== undefined) {
      body['reasoning_effort'] = request.reasoningEffort;
    }
    if (this.options.toolCalling && request.tools && request.tools.length > 0) {
      body['tools'] = request.tools.map((t) => ({
        type: 'function',
        function: { name: t.name, description: t.description, parameters: t.parameters },
      }));
      body['tool_choice'] = 'auto';
    }
    return body;
  }

  private *fromCompletion(json: unknown): Generator<ProviderChunk> {
    const choices = asRecord(json)?.['choices'];
    const choice = Array.isArray(choices) ? asRecord(choices[0]) : undefined;
    const message = asRecord(choice?.['message']);
    if (!choice || !message) throw badResponse('choices[0].message');
    const content = message['content'];
    if (typeof content === 'string' && content !== '') yield { type: 'text', delta: content };
    const toolCalls = message['tool_calls'];
    if (Array.isArray(toolCalls)) {
      const acc = new ToolCallAccumulator();
      acc.add(toolCalls.map((c, index) => ({ ...asRecord(c), index })));
      for (const call of acc.complete()) yield { type: 'tool_call', call };
    }
    const usage = mapUsage(asRecord(json)?.['usage']);
    const reason = mapFinish(choice['finish_reason']);
    yield usage ? { type: 'finish', reason, usage } : { type: 'finish', reason };
  }

  private headers(): Record<string, string> {
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      accept: 'application/json',
    };
    if (this.options.apiKey) headers['authorization'] = `Bearer ${this.options.apiKey}`;
    return headers;
  }

  private async send(url: string, init: RequestInit, deadline: DeadlineSignal): Promise<Response> {
    this.options.guard(url);
    const started = Date.now();
    let res: Response;
    try {
      res = await this.fetchImpl(url, { ...init, redirect: 'manual', signal: deadline.signal });
    } catch (err) {
      throw this.normalize(err, deadline);
    }
    this.logger.debug('provider.response', {
      data: { method: init.method, status: res.status, elapsedMs: Date.now() - started },
    });
    if (res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400)) {
      await res.body?.cancel().catch(() => undefined);
      this.options.onRedirectBlocked?.(res.status);
      throw new BlackbearError(
        ErrorCode.ProviderRedirectBlocked,
        `서버가 리다이렉트(HTTP ${res.status})를 반환했습니다. 리다이렉트는 따르지 않습니다. baseUrl을 최종 주소로 설정하세요.`,
        { details: { status: res.status } },
      );
    }
    if (!res.ok) {
      // Only 4xx bodies carry actionable messages (unknown model, tools unsupported, ...).
      let hint: string | undefined;
      if (res.status >= 400 && res.status < 500) {
        hint = serverErrorHint(await readPrefix(res, HINT_MAX_BODY));
      } else {
        await res.body?.cancel().catch(() => undefined);
      }
      throw errorForStatus(res.status, hint);
    }
    return res;
  }

  private async readJson(res: Response): Promise<unknown> {
    try {
      return await res.json();
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') throw err;
      throw badResponse('JSON');
    }
  }

  private normalize(err: unknown, deadline: DeadlineSignal): BlackbearError {
    const cause = deadline.cause();
    if (cause === 'timeout') {
      return new BlackbearError(
        ErrorCode.ProviderTimeout,
        `LLM 서버 응답 시간 초과 (${this.options.timeoutMs}ms).`,
        {
          cause: err,
          retryable: true,
        },
      );
    }
    if (cause === 'cancelled') {
      return new BlackbearError(ErrorCode.ProviderCancelled, '요청이 취소되었습니다.', {
        cause: err,
      });
    }
    if (err instanceof BlackbearError) return err;
    const sysCode = asRecord(asRecord(err)?.['cause'])?.['code'];
    return new BlackbearError(ErrorCode.ProviderNetwork, 'LLM 서버에 연결할 수 없습니다.', {
      cause: err,
      details: { cause: typeof sysCode === 'string' ? sysCode : 'unknown' },
      retryable: true,
    });
  }
}
