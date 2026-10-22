// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

/**
 * Minimal SPDX license expression parser: identifiers (optionally with `+`),
 * `AND`, `OR`, `WITH <exception>` and parentheses. Precedence: WITH > AND > OR.
 * Anything that does not parse is reported as such so the caller can treat it
 * as an unknown license.
 */

export type SpdxNode =
  | { kind: 'license'; id: string }
  | { kind: 'with'; license: string; exception: string }
  | { kind: 'and' | 'or'; left: SpdxNode; right: SpdxNode };

export type ParseResult = { ok: true; node: SpdxNode } | { ok: false; reason: string };

const TOKEN = /\s*(\(|\)|[A-Za-z0-9.+:-]+)\s*/y;

function tokenize(input: string): string[] | null {
  const tokens: string[] = [];
  TOKEN.lastIndex = 0;
  while (TOKEN.lastIndex < input.length) {
    const start = TOKEN.lastIndex;
    const match = TOKEN.exec(input);
    if (!match || TOKEN.lastIndex === start) return null;
    tokens.push(match[1] as string);
  }
  return tokens;
}

export function parseSpdx(input: string): ParseResult {
  const tokens = tokenize(input.trim());
  if (!tokens || tokens.length === 0) return { ok: false, reason: 'empty or invalid characters' };
  let pos = 0;
  const peek = (): string | undefined => tokens[pos];
  const isOp = (t: string | undefined): boolean => t === 'AND' || t === 'OR' || t === 'WITH';

  const primary = (): SpdxNode => {
    const token = tokens[pos++];
    if (token === '(') {
      const node = orExpr();
      if (tokens[pos++] !== ')') throw new Error('missing )');
      return node;
    }
    if (token === undefined || token === ')' || isOp(token))
      throw new Error(`unexpected ${token ?? 'end'}`);
    if (peek() === 'WITH') {
      pos++;
      const exception = tokens[pos++];
      if (exception === undefined || exception === '(' || exception === ')' || isOp(exception)) {
        throw new Error('missing exception');
      }
      return { kind: 'with', license: token, exception };
    }
    return { kind: 'license', id: token };
  };
  const andExpr = (): SpdxNode => {
    let left = primary();
    while (peek() === 'AND') {
      pos++;
      left = { kind: 'and', left, right: primary() };
    }
    return left;
  };
  const orExpr = (): SpdxNode => {
    let left = andExpr();
    while (peek() === 'OR') {
      pos++;
      left = { kind: 'or', left, right: andExpr() };
    }
    return left;
  };

  try {
    const node = orExpr();
    if (pos !== tokens.length) return { ok: false, reason: `unexpected ${tokens[pos]}` };
    return { ok: true, node };
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : 'parse error' };
  }
}
