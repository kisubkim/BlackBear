// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import type { ChatMessage } from '@blackbear/providers';

function sizeOf(message: ChatMessage): number {
  let size = message.content.length;
  if (message.role === 'assistant' && message.toolCalls) {
    for (const call of message.toolCalls) size += call.name.length + call.arguments.length;
  }
  return size;
}

/**
 * Conversation state for one interactive session. The system prompt is kept
 * separately so context trimming never drops it.
 */
export class Conversation {
  private readonly history: ChatMessage[] = [];

  constructor(private readonly systemPrompt?: string) {}

  get messages(): readonly ChatMessage[] {
    return this.history;
  }

  get length(): number {
    return this.history.length;
  }

  append(message: ChatMessage): void {
    this.history.push(message);
  }

  /** Drops everything after `length` (used to roll back a failed iteration). */
  truncate(length: number): void {
    this.history.length = Math.min(length, this.history.length);
  }

  clear(): void {
    this.history.length = 0;
  }

  /**
   * Messages to send, trimmed to roughly `maxChars`. Trimming cuts only at
   * user-message boundaries so assistant tool calls are never separated from
   * their tool results; the latest user turn is always kept.
   */
  contextWindow(maxChars: number): ChatMessage[] {
    const system: ChatMessage[] = this.systemPrompt
      ? [{ role: 'system', content: this.systemPrompt }]
      : [];
    const budget = maxChars - (this.systemPrompt?.length ?? 0);

    // Walk backwards one exchange (a user message and everything after it) at a time.
    let from = this.history.length;
    let used = 0;
    let pending = 0;
    for (let i = this.history.length - 1; i >= 0; i--) {
      const message = this.history[i] as ChatMessage;
      pending += sizeOf(message);
      if (message.role !== 'user') continue;
      const keepsAtLeastOne = from < this.history.length;
      if (keepsAtLeastOne && used + pending > budget) break;
      used += pending;
      pending = 0;
      from = i;
    }
    return [...system, ...this.history.slice(from)];
  }
}
