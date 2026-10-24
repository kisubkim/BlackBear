// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import picomatch from 'picomatch';

/**
 * Sensitive files: paths no tool may read, list or search. The built-in list
 * is always in effect (a lock); the admin policy and the user config can only
 * add patterns.
 *
 * Patterns are globs relative to the workspace root. A pattern without a
 * leading "/" matches at any depth ("*.pem" = "**\/*.pem"); a leading "/"
 * anchors it to the root. Matching ignores case on every platform, so
 * ".ENV" cannot be used to get around ".env" on case-insensitive file systems.
 */
export const BUILTIN_SENSITIVE_PATTERNS: readonly string[] = [
  '.env',
  '.env.*',
  '.envrc',
  '*.pem',
  '*.key',
  '*.p12',
  '*.pfx',
  '*.jks',
  '*.keystore',
  'id_rsa*',
  'id_dsa*',
  'id_ecdsa*',
  'id_ed25519*',
  '.ssh/**',
  '.gnupg/**',
  '.aws/**',
  '.azure/**',
  '.kube/config',
  '.docker/config.json',
  '.git-credentials',
  '.netrc',
  '_netrc',
  '.npmrc',
  '.pypirc',
  // Repository internals (config may hold credential URLs); Git tools read them through their own code.
  '.git/**',
];

const MAX_PATTERN_LENGTH = 256;

export type FilePatternIssue = 'empty' | 'too_long' | 'parent_reference';

/** Problems that make a pattern unusable; such entries are dropped with a policy note. */
export function filePatternIssue(pattern: string): FilePatternIssue | null {
  const trimmed = pattern.trim();
  if (trimmed === '') return 'empty';
  if (trimmed.length > MAX_PATTERN_LENGTH) return 'too_long';
  if (trimmed.split(/[\\/]/).includes('..')) return 'parent_reference';
  return null;
}

function normalizePattern(pattern: string): string {
  const p = pattern.trim().replaceAll('\\', '/');
  if (p.startsWith('/')) return p.slice(1);
  return p.startsWith('**/') ? p : `**/${p}`;
}

/** Workspace-relative path in the form patterns are matched against ("a/b/c"). */
export function toMatchPath(relativePath: string): string {
  return relativePath
    .replaceAll('\\', '/')
    .split('/')
    .filter((s) => s !== '' && s !== '.')
    .join('/');
}

/**
 * Compiled sensitive-file patterns. `match` returns the pattern that matched
 * (for audit records and messages) or null.
 */
export class SensitivePathMatcher {
  private readonly compiled: { pattern: string; test: (path: string) => boolean }[];

  constructor(readonly patterns: readonly string[]) {
    this.compiled = patterns.map((pattern) => ({
      pattern,
      test: picomatch(normalizePattern(pattern), { dot: true, nocase: true }),
    }));
  }

  match(relativePath: string): string | null {
    const path = toMatchPath(relativePath);
    if (path === '') return null;
    // A directory matching "x/**" is sensitive itself, as is anything inside a matching directory.
    const segments = path.split('/');
    for (let end = segments.length; end >= 1; end--) {
      const prefix = segments.slice(0, end).join('/');
      for (const { pattern, test } of this.compiled) {
        if (test(prefix) || (end === segments.length && test(`${prefix}/`))) return pattern;
      }
    }
    return null;
  }
}
