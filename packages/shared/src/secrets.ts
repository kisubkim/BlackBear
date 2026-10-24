// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { REDACTED } from './redact.js';

/**
 * Secret detection for content that is about to be sent to the model (tool
 * results). Unlike log redaction it keeps everything else intact, so code
 * stays readable. Pattern matching is a second line of defence only: it
 * misses secrets in unknown formats, so sensitive paths are blocked first.
 */

const TOKEN_PATTERNS: readonly RegExp[] = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----/g,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
  /\b(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{20,}/g,
  /\bglpat-[A-Za-z0-9_-]{20,}/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
  /\bAIza[0-9A-Za-z_-]{35}\b/g,
  /\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{20,}/g,
  /\bnpm_[A-Za-z0-9]{36}\b/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/g,
];

// scheme://user:password@host - only the password part is replaced.
const URL_PASSWORD = /\b([a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:)([^/\s@]+)@/gi;

const SECRET_NAME =
  /(?:password|passwd|pwd|secret|api[_-]?key|access[_-]?key|auth[_-]?token|access[_-]?token|refresh[_-]?token|client[_-]?secret|private[_-]?key|credentials?)$/i;

// KEY = "value", KEY: 'value', KEY=value (env/ini/yaml style).
const ASSIGNMENT = /([A-Za-z_][\w.-]*)(\s*[:=]\s*)(["'`]?)([^\s"'`,;]+)\3/g;

// Unquoted values that are code or placeholders rather than secrets.
const NOT_A_SECRET =
  /^(?:string|number|boolean|bool|int|str|null|none|nil|undefined|true|false|any|unknown|required|optional|changeme|x+|\*+)$/i;

function looksLikeSecretValue(value: string, quoted: boolean): boolean {
  if (value.length < 6) return false;
  if (value === REDACTED) return false;
  // References to other values: ${VAR}, $VAR, {{ template }}, process.env.X, function calls.
  if (/^[$%{<]/.test(value) || /[()[\]{}]/.test(value) || value.includes('process.env')) {
    return false;
  }
  if (!quoted && NOT_A_SECRET.test(value)) return false;
  if (!quoted && /^[A-Za-z_][\w]*(?:\.[A-Za-z_]\w*)+$/.test(value)) return false; // a.b.c member access
  return true;
}

export interface MaskResult {
  text: string;
  /** Number of values replaced. */
  count: number;
}

/** Replaces secret-looking values with `[REDACTED]` and counts them. */
export function maskSecrets(input: string): MaskResult {
  let count = 0;
  let text = input;
  for (const pattern of TOKEN_PATTERNS) {
    text = text.replace(pattern, () => {
      count++;
      return REDACTED;
    });
  }
  text = text.replace(URL_PASSWORD, (_m, prefix: string) => {
    count++;
    return `${prefix}${REDACTED}@`;
  });
  text = text.replace(
    ASSIGNMENT,
    (match, name: string, sep: string, quote: string, value: string) => {
      if (!SECRET_NAME.test(name) || !looksLikeSecretValue(value, quote !== '')) return match;
      count++;
      return `${name}${sep}${quote}${REDACTED}${quote}`;
    },
  );
  return { text, count };
}
