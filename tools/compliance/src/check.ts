// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { classifyLicense, findException } from './policy.js';
import type { LicensePolicy, Verdict } from './policy.js';
import type { Component } from './sbom.js';

export type Scope = 'prod' | 'dev';

export interface Finding {
  ref: string;
  scope: Scope;
  license: string;
  verdict: Verdict;
  /** Set when a package exception from the policy was applied. */
  exception?: string;
}

export interface CheckResult {
  violations: Finding[];
  warnings: Finding[];
  /** Components that passed, by verdict. */
  counts: Record<Verdict, number>;
  checked: number;
}

/**
 * Rules
 * - First-party workspace packages are skipped here (checked separately).
 * - Shipped (prod) dependencies must be `allowed` or `reviewed`, or carry a package exception.
 * - Dev-only dependencies fail only when `forbidden`; `review-required`/`unknown` are warnings,
 *   because they are not redistributed with the product.
 */
export function checkComponents(
  prod: readonly Component[],
  all: readonly Component[],
  policy: LicensePolicy,
): CheckResult {
  const prodRefs = new Set(prod.map((c) => c.ref));
  const seen = new Set<string>();
  const result: CheckResult = {
    violations: [],
    warnings: [],
    counts: { allowed: 0, reviewed: 0, 'review-required': 0, unknown: 0, forbidden: 0 },
    checked: 0,
  };

  for (const c of [...prod, ...all]) {
    if (seen.has(c.ref) || c.name.startsWith(policy.firstParty.scope)) continue;
    seen.add(c.ref);
    result.checked++;
    const scope: Scope = prodRefs.has(c.ref) ? 'prod' : 'dev';
    const verdict = classifyLicense(c.license, policy);
    result.counts[verdict]++;
    const finding: Finding = { ref: c.ref, scope, license: c.license ?? '(없음)', verdict };

    if (verdict === 'allowed' || verdict === 'reviewed') continue;
    const exception = findException(c.name, c.version, policy);
    if (exception && verdict !== 'forbidden') {
      finding.exception = `${exception.approvedBy}: ${exception.reason}`;
      result.warnings.push(finding);
      continue;
    }
    if (verdict === 'forbidden' || scope === 'prod') result.violations.push(finding);
    else result.warnings.push(finding);
  }
  return result;
}

export interface FirstPartyPackage {
  name: string;
  license: unknown;
  private: unknown;
}

/** Every workspace package must be private and carry the proprietary license marker. */
export function checkFirstParty(
  packages: readonly FirstPartyPackage[],
  policy: LicensePolicy,
): string[] {
  const problems: string[] = [];
  for (const p of packages) {
    if (!p.name.startsWith(policy.firstParty.scope) && p.name !== 'blackbear-monorepo') {
      problems.push(`${p.name}: 패키지 범위가 ${policy.firstParty.scope}가 아닙니다`);
    }
    if (p.license !== policy.firstParty.license) {
      problems.push(
        `${p.name}: license가 "${policy.firstParty.license}"가 아닙니다 (${String(p.license)})`,
      );
    }
    if (p.private !== true) problems.push(`${p.name}: "private": true가 아닙니다`);
  }
  return problems;
}
