// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

/**
 * Span and metric attributes are allow-listed (ADR 0011): only these keys,
 * each with a fixed type, and strings only in a short identifier shape. Text
 * that could carry a prompt, code, a path or tool output cannot pass: it
 * contains spaces, is too long or has characters outside the shape, and is
 * dropped rather than shortened.
 */
export const ATTRIBUTE_TYPES = {
  'bb.model': 'string',
  'bb.provider': 'string',
  'bb.server': 'string',
  'bb.mode': 'string',
  'bb.status': 'string',
  'bb.reason': 'string',
  'bb.tool.name': 'string',
  'bb.tool.ok': 'bool',
  'bb.token.type': 'string',
  'bb.error.code': 'string',
  'bb.iterations': 'int',
  'bb.tokens.prompt': 'int',
  'bb.tokens.completion': 'int',
  'http.status_code': 'int',
} as const;

export type AttributeKey = keyof typeof ATTRIBUTE_TYPES;
export type AttributeValue = string | number | boolean;
export type Attributes = Partial<Record<AttributeKey, AttributeValue>>;

/** Identifier shape: model names ("gemma4:12b", "Qwen/Qwen3-32B"), tool names, codes. */
const SAFE_STRING = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,63}$/;

export function isAttributeKey(key: string): key is AttributeKey {
  return Object.prototype.hasOwnProperty.call(ATTRIBUTE_TYPES, key);
}

/** Keeps only allow-listed keys with values of the right type and shape. */
export function sanitizeAttributes(input: Readonly<Record<string, unknown>>): {
  attributes: Attributes;
  dropped: number;
} {
  const attributes: Attributes = {};
  let dropped = 0;
  for (const [key, value] of Object.entries(input)) {
    if (value === undefined) continue;
    if (!isAttributeKey(key)) {
      dropped++;
      continue;
    }
    const type = ATTRIBUTE_TYPES[key];
    const ok =
      type === 'string'
        ? typeof value === 'string' && SAFE_STRING.test(value)
        : type === 'int'
          ? typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
          : typeof value === 'boolean';
    if (ok) attributes[key] = value as AttributeValue;
    else dropped++;
  }
  return { attributes, dropped };
}

/** Stable key for grouping metric points by their attributes. */
export function attributeKey(attributes: Attributes): string {
  return JSON.stringify(Object.entries(attributes).sort(([a], [b]) => (a < b ? -1 : 1)));
}
