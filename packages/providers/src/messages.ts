// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

export interface ToolCall {
  id: string;
  name: string;
  /** Raw JSON string as produced by the model; parsed and validated by the tool. */
  arguments: string;
}

/** An image sent with a user message (pasted with Alt+V). Kept in memory only, not in sessions. */
export type ImageMime = 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';

export interface ImageAttachment {
  mime: ImageMime;
  /** Base64 data. */
  data: string;
}

export type ChatMessage =
  | { role: 'system'; content: string }
  | { role: 'user'; content: string; images?: readonly ImageAttachment[] }
  | { role: 'assistant'; content: string; toolCalls?: readonly ToolCall[] }
  | { role: 'tool'; toolCallId: string; name: string; content: string };

export type Role = ChatMessage['role'];

/** JSON Schema object describing tool parameters (OpenAI function-calling format). */
export type JsonSchema = Readonly<Record<string, unknown>>;

export interface ToolSpec {
  name: string;
  description: string;
  parameters: JsonSchema;
}
