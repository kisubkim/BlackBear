// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import type { ChatMessage, ToolCall, ToolSpec } from './messages.js';

export const REASONING_EFFORTS = ['low', 'medium', 'high'] as const;
export type ReasoningEffort = (typeof REASONING_EFFORTS)[number];

export interface ChatRequest {
  model: string;
  messages: readonly ChatMessage[];
  /** Tools the policy allows; empty or omitted means no tool calling. */
  tools?: readonly ToolSpec[];
  temperature?: number;
  maxTokens?: number;
  /** Reasoning effort for models that support it (sent as `reasoning_effort`). */
  reasoningEffort?: ReasoningEffort;
}

export type FinishReason = 'stop' | 'tool_calls' | 'length' | 'other';

export interface Usage {
  promptTokens: number;
  completionTokens: number;
}

export type ProviderChunk =
  | { type: 'text'; delta: string }
  /** Emitted once a tool call is fully assembled. */
  | { type: 'tool_call'; call: ToolCall }
  | { type: 'finish'; reason: FinishReason; usage?: Usage };

export interface ModelInfo {
  id: string;
  /** "vllm", "llamacpp", "library" (Ollama), ... - hints which server this is. */
  ownedBy?: string;
  /** Context window the server runs the model with, when it says (vLLM `max_model_len`). */
  contextLength?: number;
}

/** Whether the server accepts OpenAI `tools` for a model (see probeToolCalling). */
export type ToolCallingProbe = { supported: true } | { supported: false; hint?: string };

/**
 * LLM provider abstraction. Implementations must:
 * - honor `signal` promptly and throw BB_PROVIDER_CANCELLED / BB_PROVIDER_TIMEOUT;
 * - throw only BlackbearError, with messages free of prompt or response content;
 * - end every successful stream with exactly one `finish` chunk.
 */
export interface LlmProvider {
  readonly id: string;
  /** Human-readable target for status lines, e.g. `ollama @ http://127.0.0.1:11434/v1`. */
  readonly label: string;
  readonly supportsTools: boolean;
  listModels(signal?: AbortSignal): Promise<ModelInfo[]>;
  streamChat(request: ChatRequest, signal?: AbortSignal): AsyncIterable<ProviderChunk>;
}
