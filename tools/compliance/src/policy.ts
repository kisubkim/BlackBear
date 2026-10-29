// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { readFileSync } from 'node:fs';
import { parseSpdx } from './spdx.js';
import type { SpdxNode } from './spdx.js';

/** Ordered from best to worst; `OR` picks the best branch, `AND` the worst. */
export const VERDICTS = ['allowed', 'reviewed', 'review-required', 'unknown', 'forbidden'] as const;
export type Verdict = (typeof VERDICTS)[number];

export interface ReviewRecord {
  license: string;
  reviewedOn: string;
  reviewer: string;
  note: string;
}

export interface PackageException {
  name: string;
  /** Omitted = any version. */
  version?: string;
  reason: string;
  approvedBy: string;
  approvedOn: string;
}

export interface LicensePolicy {
  allowed: string[];
  reviewed: ReviewRecord[];
  /** Entries ending in `-` match as prefixes (e.g. `LGPL-`); others match exactly or as `<entry>-*`. */
  reviewRequired: string[];
  forbidden: string[];
  packageExceptions: PackageException[];
  firstParty: { scope: string; license: string };
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((v) => typeof v === 'string');
}

export function parsePolicy(raw: unknown): LicensePolicy {
  const p = raw as Partial<LicensePolicy> | null;
  if (
    !p ||
    !isStringArray(p.allowed) ||
    !Array.isArray(p.reviewed) ||
    !isStringArray(p.reviewRequired) ||
    !isStringArray(p.forbidden) ||
    !Array.isArray(p.packageExceptions) ||
    typeof p.firstParty?.scope !== 'string' ||
    typeof p.firstParty.license !== 'string'
  ) {
    throw new Error('license-policy.json: invalid structure');
  }
  for (const r of p.reviewed) {
    if (
      typeof r?.license !== 'string' ||
      typeof r.reviewer !== 'string' ||
      typeof r.reviewedOn !== 'string'
    ) {
      throw new Error(
        'license-policy.json: each reviewed entry needs license, reviewer, reviewedOn',
      );
    }
  }
  for (const e of p.packageExceptions) {
    if (
      typeof e?.name !== 'string' ||
      typeof e.reason !== 'string' ||
      typeof e.approvedBy !== 'string'
    ) {
      throw new Error('license-policy.json: each package exception needs name, reason, approvedBy');
    }
  }
  return p as LicensePolicy;
}

export function loadPolicy(path: string): LicensePolicy {
  return parsePolicy(JSON.parse(readFileSync(path, 'utf8')) as unknown);
}

function matches(id: string, entry: string): boolean {
  const a = id.toUpperCase();
  const b = entry.toUpperCase();
  return b.endsWith('-') ? a.startsWith(b) : a === b || a.startsWith(`${b}-`);
}

function classifyId(rawId: string, policy: LicensePolicy): Verdict {
  // `GPL-2.0+` means "or later"; the family decides the verdict either way.
  const id = rawId.replace(/\+$/, '');
  if (policy.forbidden.some((e) => matches(id, e))) return 'forbidden';
  // A recorded review of this exact license settles its family's review requirement
  // (e.g. EPL-2.0 reviewed, other EPL versions still to review); forbidden stays forbidden.
  if (policy.reviewed.some((r) => r.license.toUpperCase() === id.toUpperCase())) return 'reviewed';
  if (policy.reviewRequired.some((e) => matches(id, e))) return 'review-required';
  if (policy.allowed.some((e) => e.toUpperCase() === id.toUpperCase())) return 'allowed';
  return 'unknown';
}

const rank = (v: Verdict): number => VERDICTS.indexOf(v);

function evaluateNode(node: SpdxNode, policy: LicensePolicy): Verdict {
  switch (node.kind) {
    case 'license':
      return classifyId(node.id, policy);
    case 'with':
      // License exceptions change obligations in ways a table cannot capture: always a human review.
      return classifyId(node.license, policy) === 'forbidden' ? 'forbidden' : 'review-required';
    case 'or': {
      const l = evaluateNode(node.left, policy);
      const r = evaluateNode(node.right, policy);
      return rank(l) <= rank(r) ? l : r;
    }
    case 'and': {
      const l = evaluateNode(node.left, policy);
      const r = evaluateNode(node.right, policy);
      return rank(l) >= rank(r) ? l : r;
    }
  }
}

/** Classifies a license expression. Missing or unparseable expressions are `unknown`. */
export function classifyLicense(expression: string | undefined, policy: LicensePolicy): Verdict {
  if (expression === undefined || expression.trim() === '') return 'unknown';
  const parsed = parseSpdx(expression);
  return parsed.ok ? evaluateNode(parsed.node, policy) : 'unknown';
}

export function findException(
  name: string,
  version: string,
  policy: LicensePolicy,
): PackageException | undefined {
  return policy.packageExceptions.find(
    (e) => e.name === name && (e.version === undefined || e.version === version),
  );
}
