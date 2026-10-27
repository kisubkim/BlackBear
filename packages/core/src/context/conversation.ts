// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import type { ChatMessage } from '@blackbear/providers';

/** Size of one message in some unit (characters, estimated tokens, ...). */
export type MessageMeasure = (message: ChatMessage) => number;

export const charSize: MessageMeasure = (message) => {
  let size = message.content.length;
  if (message.role === 'assistant' && message.toolCalls) {
    for (const call of message.toolCalls) size += call.name.length + call.arguments.length;
  }
  return size;
};

export interface ContextWindow {
  /** System prompt (if any) followed by the kept history. */
  messages: ChatMessage[];
  /** History messages left out because they did not fit. */
  droppedMessages: number;
  /** Total size of `messages` in the measure's unit. */
  size: number;
}

/**
 * Conversation state for one interactive session. The system prompt is kept
 * separately so context trimming never drops it.
 */
export class Conversation {
  private readonly history: ChatMessage[] = [];
  private role: string | undefined;
  private project: string | undefined;

  constructor(private readonly systemPrompt?: string) {}

  /** System prompt as sent: the base prompt, the project files, then the current role instruction. */
  get system(): string | undefined {
    const parts = [this.systemPrompt, this.project, this.role].filter(
      (p) => p !== undefined && p !== '',
    );
    return parts.length === 0 ? undefined : parts.join('\n\n');
  }

  /** Sets the project section (instructions and state read from the workspace). */
  setProject(section: string | undefined): void {
    this.project = section;
  }

  /** Sets the role instruction of the current mode (appended to the system prompt). */
  setRole(instruction: string | undefined): void {
    this.role = instruction;
  }

  get messages(): readonly ChatMessage[] {
    return this.history;
  }

  get length(): number {
    return this.history.length;
  }

  append(message: ChatMessage): void {
    this.history.push(message);
  }

  /** Replaces the history, e.g. when a saved session is restored. */
  replace(messages: readonly ChatMessage[]): void {
    this.history.length = 0;
    this.history.push(...messages);
  }

  /** Drops everything after `length` (used to roll back a failed iteration). */
  truncate(length: number): void {
    this.history.length = Math.min(length, this.history.length);
  }

  clear(): void {
    this.history.length = 0;
  }

  /**
   * Removes pasted images from the history (their `[이미지 N]` marker stays in
   * the text). Called when a turn ends: an image is sent with its own turn
   * only, so it is not kept in memory or sent again with every later request.
   */
  dropImages(): number {
    let dropped = 0;
    this.history.forEach((m, i) => {
      if (m.role === 'user' && m.images && m.images.length > 0) {
        dropped += m.images.length;
        this.history[i] = { role: 'user', content: m.content };
      }
    });
    return dropped;
  }

  /**
   * Messages to send, trimmed to `budget` (in `measure` units). Trimming cuts
   * only at user-message boundaries so assistant tool calls are never separated
   * from their tool results; the latest user turn is always kept.
   */
  window(budget: number, measure: MessageMeasure = charSize): ContextWindow {
    const prompt = this.system;
    const system: ChatMessage[] = prompt ? [{ role: 'system', content: prompt }] : [];
    const systemSize = system.reduce((sum, m) => sum + measure(m), 0);
    const available = budget - systemSize;

    // Walk backwards one exchange (a user message and everything after it) at a time.
    let from = this.history.length;
    let used = 0;
    let pending = 0;
    for (let i = this.history.length - 1; i >= 0; i--) {
      const message = this.history[i] as ChatMessage;
      pending += measure(message);
      if (message.role !== 'user') continue;
      const keepsAtLeastOne = from < this.history.length;
      if (keepsAtLeastOne && used + pending > available) break;
      used += pending;
      pending = 0;
      from = i;
    }
    return {
      messages: [...system, ...this.history.slice(from)],
      droppedMessages: from,
      size: systemSize + used,
    };
  }
}
