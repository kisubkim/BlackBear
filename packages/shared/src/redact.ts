// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

/**
 * Redaction applied to every structured log record before it is written.
 *
 * Two classes of fields are removed:
 * - secrets (API keys, tokens, passwords, cookies): replaced with a marker;
 * - content (prompts, model output, source code, tool arguments): replaced
 *   with its length only, so diagnostics stay useful without leaking data.
 * String values are additionally scrubbed for secret-looking patterns.
 */

export const REDACTED = '[REDACTED]';

const SECRET_KEY =
  /(api[-_]?key|authorization|bearer|token|secret|password|passwd|cookie|credential|private[-_]?key|session)/i;

const CONTENT_KEY =
  /^(prompt|prompts|content|contents|message|messages|input|output|text|delta|source|code_?text|body|arguments|args|completion|choices|result|preview|file_?content)$/i;

const SECRET_PATTERNS: readonly RegExp[] = [
  /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi,
  /\bsk-[A-Za-z0-9_-]{8,}/g,
  /\b(?:ghp|gho|ghu|ghs|github_pat)_[A-Za-z0-9_]{10,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
];

// Credentials embedded in URLs: scheme://user:pass@host
const URL_CREDENTIALS = /([a-z][a-z0-9+.-]*:\/\/)[^/\s:@]+(?::[^/\s@]*)?@/gi;
// Secret-looking query parameters: ?api_key=..., &token=...
const QUERY_SECRET = /([?&](?:api[-_]?key|key|token|access_token|secret|password)=)[^&\s#]+/gi;

const MAX_DEPTH = 6;
const MAX_STRING = 2_000;

export function scrubString(value: string): string {
  let out = value;
  for (const pattern of SECRET_PATTERNS) out = out.replace(pattern, REDACTED);
  out = out.replace(URL_CREDENTIALS, `$1${REDACTED}@`);
  out = out.replace(QUERY_SECRET, `$1${REDACTED}`);
  if (out.length > MAX_STRING) out = `${out.slice(0, MAX_STRING)}…[truncated]`;
  return out;
}

function omitted(value: unknown): string {
  if (typeof value === 'string') return `[OMITTED len=${value.length}]`;
  if (Array.isArray(value)) return `[OMITTED items=${value.length}]`;
  return '[OMITTED]';
}

export function redact(value: unknown): unknown {
  return redactInner(value, 0, new WeakSet());
}

function redactInner(value: unknown, depth: number, seen: WeakSet<object>): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return scrubString(value);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value === 'bigint') return value.toString();
  if (typeof value !== 'object') return `[${typeof value}]`;
  if (seen.has(value)) return '[Circular]';
  if (depth >= MAX_DEPTH) return '[MaxDepth]';
  seen.add(value);

  if (value instanceof Error) {
    // Error messages from third-party code may echo payloads; keep the name only.
    const code = (value as { code?: unknown }).code;
    return { name: value.name, ...(typeof code === 'string' ? { code } : {}) };
  }
  if (Array.isArray(value)) return value.map((item) => redactInner(item, depth + 1, seen));

  const out: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value)) {
    // Numeric/boolean values under secret-like keys (e.g. `promptTokens`) are counters, not secrets.
    const scalar = typeof child === 'number' || typeof child === 'boolean';
    if (SECRET_KEY.test(key) && !scalar) out[key] = REDACTED;
    else if (CONTENT_KEY.test(key)) out[key] = omitted(child);
    else out[key] = redactInner(child, depth + 1, seen);
  }
  return out;
}
