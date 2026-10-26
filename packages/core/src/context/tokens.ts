// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import type { ChatMessage } from '@blackbear/providers';

// Hangul, kana, CJK ideographs: tokenizers typically spend about one token per character.
const WIDE =
  /[\u1100-\u11ff\u3040-\u30ff\u3130-\u318f\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7a3\uf900-\ufaff]/u;
/** Average characters per token for other text (code, English). */
const CHARS_PER_TOKEN = 3.5;
/** Role markers and separators added by chat templates. */
export const MESSAGE_OVERHEAD_TOKENS = 4;

/** Rough, tokenizer-independent token estimate. */
export function estimateTextTokens(text: string): number {
  let wide = 0;
  let other = 0;
  for (const ch of text) {
    if (WIDE.test(ch)) wide++;
    else other++;
  }
  return Math.ceil(wide + other / CHARS_PER_TOKEN);
}

/** Rough cost of one image for vision models (they use roughly 250-1,500 tokens each). */
export const IMAGE_TOKENS = 1_000;

export function estimateMessageTokens(message: ChatMessage): number {
  let tokens = MESSAGE_OVERHEAD_TOKENS + estimateTextTokens(message.content);
  if (message.role === 'user' && message.images) tokens += message.images.length * IMAGE_TOKENS;
  if (message.role === 'assistant' && message.toolCalls) {
    for (const call of message.toolCalls) {
      tokens += MESSAGE_OVERHEAD_TOKENS + estimateTextTokens(call.name + call.arguments);
    }
  }
  return tokens;
}

const MIN_RATIO = 0.5;
const MAX_RATIO = 3;

/**
 * Heuristic estimate corrected by the server's reported `prompt_tokens`. The
 * ratio actual/estimated is smoothed so a single odd response cannot swing the
 * budget, and clamped so a bogus usage report cannot disable trimming.
 */
export class TokenEstimator {
  private correction = 1;

  get ratio(): number {
    return this.correction;
  }

  /** Uncorrected estimate. */
  raw(message: ChatMessage): number {
    return estimateMessageTokens(message);
  }

  estimate(message: ChatMessage): number {
    return Math.ceil(this.raw(message) * this.correction);
  }

  calibrate(rawEstimate: number, actualTokens: number): void {
    if (rawEstimate <= 0 || actualTokens <= 0 || !Number.isFinite(actualTokens)) return;
    const observed = Math.min(MAX_RATIO, Math.max(MIN_RATIO, actualTokens / rawEstimate));
    this.correction = this.correction * 0.5 + observed * 0.5;
  }
}
