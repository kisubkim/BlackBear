// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import type { ChatMessage } from '@blackbear/providers';
import { charSize } from './conversation.js';
import type { Conversation } from './conversation.js';
import { TokenEstimator, estimateTextTokens } from './tokens.js';

export interface ContextManagerOptions {
  /** Server context window in tokens. When unset, the character budget is used. */
  contextTokens?: number | undefined;
  /** Tokens kept free for the answer; defaults to `maxTokens` or a quarter of the window (max 1024). */
  reserveOutputTokens?: number | undefined;
  /** Character budget used when `contextTokens` is unknown. */
  maxChars: number;
}

export interface ContextBuild {
  messages: ChatMessage[];
  droppedMessages: number;
  /** Corrected token estimate of `messages` plus `extraTokens`. */
  estimatedTokens: number;
  /** Uncorrected estimate, used for calibration against the server's usage report. */
  rawTokens: number;
  /** Budget the messages were fitted into, in the unit of `unit`. */
  budget: number;
  unit: 'tokens' | 'chars';
}

/**
 * Builds the message list for each model call within a budget. With a known
 * context window it budgets in (estimated) tokens and keeps calibrating the
 * estimate from `usage.prompt_tokens`; otherwise it falls back to characters.
 */
export class ContextManager {
  readonly estimator = new TokenEstimator();

  constructor(private readonly options: ContextManagerOptions) {}

  private reserve(contextTokens: number): number {
    return this.options.reserveOutputTokens ?? Math.min(1024, Math.floor(contextTokens / 4));
  }

  /** `extraTokens` covers non-message input such as tool definitions. */
  build(conversation: Conversation, extraTokens = 0): ContextBuild {
    const { contextTokens, maxChars } = this.options;
    const window =
      contextTokens === undefined
        ? conversation.window(maxChars, charSize)
        : conversation.window(contextTokens - this.reserve(contextTokens) - extraTokens, (m) =>
            this.estimator.estimate(m),
          );
    const rawTokens =
      window.messages.reduce((sum, m) => sum + this.estimator.raw(m), 0) + extraTokens;
    return {
      messages: window.messages,
      droppedMessages: window.droppedMessages,
      rawTokens,
      estimatedTokens: Math.ceil(rawTokens * this.estimator.ratio),
      budget: contextTokens === undefined ? maxChars : contextTokens - this.reserve(contextTokens),
      unit: contextTokens === undefined ? 'chars' : 'tokens',
    };
  }

  /** Feeds back the server-reported prompt size for the request built from `build`. */
  observe(build: ContextBuild, promptTokens: number): void {
    this.estimator.calibrate(build.rawTokens, promptTokens);
  }
}

export function estimateToolSpecTokens(specs: readonly unknown[]): number {
  return specs.length === 0 ? 0 : estimateTextTokens(JSON.stringify(specs));
}
