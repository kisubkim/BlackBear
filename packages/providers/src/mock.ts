// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { BlackbearError, ErrorCode, sleep } from '@blackbear/shared';
import type { ChatMessage, ToolCall } from './messages.js';
import type { ChatRequest, LlmProvider, ModelInfo, ProviderChunk } from './provider.js';

export interface MockTurn {
  /** Text streamed back word by word. */
  text?: string;
  toolCalls?: ReadonlyArray<{ name: string; arguments: Record<string, unknown> }>;
  /** Thrown instead of answering (after `text`, if any, has been streamed). */
  error?: BlackbearError;
}

export interface MockProviderOptions {
  /** Scripted answers, consumed one per `streamChat` call. When exhausted, echo mode is used. */
  script?: readonly MockTurn[];
  models?: readonly string[];
  /** Delay between streamed chunks, to make streaming visible in the TUI. */
  chunkDelayMs?: number;
}

/**
 * Deterministic in-process provider. No network access. Used by tests and by
 * `--mock` so the TUI can be exercised without an LLM server.
 *
 * Echo mode (no script left): answers with the last user message; if that
 * message mentions time ("시간"/"time") and `current_time` is offered, it
 * first calls that tool, to demonstrate tool events.
 */
/** Requests the mock remembers (tests look at the first few). */
const MAX_KEPT_REQUESTS = 200;

export class MockProvider implements LlmProvider {
  readonly id = 'mock';
  readonly label = 'mock (네트워크 없음)';
  readonly supportsTools = true;
  readonly requests: ChatRequest[] = [];
  private readonly script: MockTurn[];
  private callSeq = 0;

  constructor(private readonly options: MockProviderOptions = {}) {
    this.script = [...(options.script ?? [])];
  }

  listModels(): Promise<ModelInfo[]> {
    return Promise.resolve(
      (this.options.models ?? ['mock-echo']).map((id) => ({ id, ownedBy: 'blackbear' })),
    );
  }

  async *streamChat(request: ChatRequest, signal?: AbortSignal): AsyncGenerator<ProviderChunk> {
    this.requests.push(request);
    // Long --mock sessions: only the latest requests are kept for inspection.
    if (this.requests.length > MAX_KEPT_REQUESTS) this.requests.shift();
    const turn = this.script.shift() ?? this.echo(request);
    const words = turn.text ? turn.text.split(/(?<=\s)/) : [];
    for (const word of words) {
      await this.tick(signal);
      yield { type: 'text', delta: word };
    }
    if (turn.error) throw turn.error;
    await this.tick(signal);
    const calls: ToolCall[] = (turn.toolCalls ?? []).map((c) => ({
      id: `mock_call_${++this.callSeq}`,
      name: c.name,
      arguments: JSON.stringify(c.arguments),
    }));
    for (const call of calls) yield { type: 'tool_call', call };
    yield {
      type: 'finish',
      reason: calls.length > 0 ? 'tool_calls' : 'stop',
      usage: { promptTokens: 0, completionTokens: words.length },
    };
  }

  private async tick(signal?: AbortSignal): Promise<void> {
    if (signal?.aborted)
      throw new BlackbearError(ErrorCode.ProviderCancelled, '요청이 취소되었습니다.');
    if (this.options.chunkDelayMs) {
      try {
        await sleep(this.options.chunkDelayMs, signal);
      } catch {
        throw new BlackbearError(ErrorCode.ProviderCancelled, '요청이 취소되었습니다.');
      }
    }
  }

  private echo(request: ChatRequest): MockTurn {
    const messages = request.messages;
    const last: ChatMessage | undefined = messages[messages.length - 1];
    if (last?.role === 'tool') {
      return { text: `(mock) 도구 ${last.name} 결과를 받았습니다: ${last.content}` };
    }
    const lastUser = [...messages].reverse().find((m) => m.role === 'user');
    const text = lastUser?.content ?? '';
    const wantsTime = /시간|time/i.test(text);
    if (wantsTime && request.tools?.some((t) => t.name === 'current_time')) {
      return {
        text: '(mock) 현재 시간을 확인하겠습니다. ',
        toolCalls: [{ name: 'current_time', arguments: {} }],
      };
    }
    return { text: `(mock) 입력하신 내용: ${text}` };
  }
}
