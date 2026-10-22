// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { endpointMatches, formatEndpoint, hostIsDenied, parseEndpoint } from './endpoint.js';
import type { EndpointPolicy, NormalizedEndpoint } from './endpoint.js';
import { DEFAULT_MAX_ITERATIONS, HARD_MAX_ITERATIONS } from './schema.js';
import type { AdminPolicy, UserConfig } from './schema.js';

/**
 * Policy precedence (highest first). Resolution is deterministic: inputs are
 * de-duplicated and sorted, so the order of entries in a file never matters.
 *
 * 1. Built-in locks  - shell execution and untrusted tools are disabled and
 *                      cannot be enabled by any file in Phase 1.
 * 2. Admin policy    - the ceiling. Within it, deny beats allow
 *                      (`deniedHosts` removes matching `allowedEndpoints`).
 *                      If the admin file is present but invalid, everything
 *                      falls back to the built-in baseline (fail closed).
 * 3. User config     - may only narrow: allowlist entries must lie inside an
 *                      admin entry, tools can only be disabled, limits can only
 *                      be lowered. Anything broader is dropped with a note.
 * 4. Built-in base   - default deny: no endpoints, no tools.
 */

export type SourceStatus = 'loaded' | 'absent' | 'invalid';

export interface PolicySource {
  status: SourceStatus;
  path: string;
  /** True when the admin path came from the developer override env var. */
  override?: boolean;
}

export type PolicyNoteKind =
  | 'admin_invalid_fail_closed'
  | 'admin_absent_default_deny'
  | 'admin_entry_invalid'
  | 'admin_entry_denied_host'
  | 'user_entry_invalid'
  | 'user_entry_outside_admin'
  | 'user_limit_capped';

export interface PolicyNote {
  kind: PolicyNoteKind;
  detail: string;
}

export interface EffectivePolicy {
  sources: { admin: PolicySource; user: PolicySource };
  network: EndpointPolicy;
  models: { allowed: readonly string[] | null };
  tools: { allowed: readonly string[] };
  execution: { shell: 'disabled'; untrustedTools: 'disabled' };
  agent: { maxIterations: number };
  notes: readonly PolicyNote[];
}

export interface ResolveInput {
  admin: { source: PolicySource; policy: AdminPolicy | null };
  user: { source: PolicySource; config: UserConfig };
}

const LOCKED_EXECUTION = { shell: 'disabled', untrustedTools: 'disabled' } as const;

function sortedUnique(values: Iterable<string>): string[] {
  return [...new Set(values)].sort();
}

function sortEndpoints(list: NormalizedEndpoint[]): NormalizedEndpoint[] {
  const byKey = new Map(list.map((e) => [formatEndpoint(e), e]));
  return [...byKey.keys()].sort().map((k) => byKey.get(k) as NormalizedEndpoint);
}

export function resolvePolicy(input: ResolveInput): EffectivePolicy {
  const notes: PolicyNote[] = [];
  const { admin, user } = input;
  const sources = { admin: admin.source, user: user.source };

  if (admin.policy === null) {
    notes.push(
      admin.source.status === 'invalid'
        ? {
            kind: 'admin_invalid_fail_closed',
            detail: '관리자 정책이 유효하지 않아 기본 거부 정책을 적용합니다',
          }
        : {
            kind: 'admin_absent_default_deny',
            detail: '관리자 정책이 없어 기본 거부 정책을 적용합니다',
          },
    );
    return {
      sources,
      network: { allowedEndpoints: [], deniedHosts: [], requireTls: false },
      models: { allowed: [] },
      tools: { allowed: [] },
      execution: LOCKED_EXECUTION,
      agent: { maxIterations: Math.min(user.config.agent.maxIterations, DEFAULT_MAX_ITERATIONS) },
      notes,
    };
  }

  const policy = admin.policy;
  const deniedHosts = sortedUnique(policy.network.deniedHosts.map((h) => h.toLowerCase()));

  // Level 2: admin allowlist minus admin deny list.
  const adminEndpoints: NormalizedEndpoint[] = [];
  for (const rule of policy.network.allowedEndpoints) {
    const parsed = parseEndpoint(rule.url);
    if (!parsed.ok) {
      notes.push({ kind: 'admin_entry_invalid', detail: `${rule.url}: ${parsed.error}` });
      continue;
    }
    if (hostIsDenied(parsed.endpoint.host, deniedHosts)) {
      notes.push({ kind: 'admin_entry_denied_host', detail: formatEndpoint(parsed.endpoint) });
      continue;
    }
    adminEndpoints.push(parsed.endpoint);
  }

  // Level 3: user may only narrow.
  let allowedEndpoints = adminEndpoints;
  const userList = user.config.restrictions.allowedEndpoints;
  if (userList !== undefined) {
    allowedEndpoints = [];
    for (const raw of userList) {
      const parsed = parseEndpoint(raw);
      if (!parsed.ok) {
        notes.push({ kind: 'user_entry_invalid', detail: `${raw}: ${parsed.error}` });
        continue;
      }
      if (!adminEndpoints.some((rule) => endpointMatches(parsed.endpoint, rule))) {
        notes.push({ kind: 'user_entry_outside_admin', detail: formatEndpoint(parsed.endpoint) });
        continue;
      }
      allowedEndpoints.push(parsed.endpoint);
    }
  }

  const disabled = new Set(user.config.restrictions.disabledTools);
  const tools = sortedUnique(policy.tools.allowed.filter((t) => !disabled.has(t)));

  const ceiling = Math.min(policy.agent.maxIterations, HARD_MAX_ITERATIONS);
  if (user.config.agent.maxIterations > ceiling) {
    notes.push({
      kind: 'user_limit_capped',
      detail: `agent.maxIterations ${user.config.agent.maxIterations} → ${ceiling}`,
    });
  }

  return {
    sources,
    network: {
      allowedEndpoints: sortEndpoints(allowedEndpoints),
      deniedHosts,
      requireTls: policy.network.requireTls,
    },
    models: { allowed: policy.models.allowed ? sortedUnique(policy.models.allowed) : null },
    tools: { allowed: tools },
    execution: LOCKED_EXECUTION,
    agent: { maxIterations: Math.min(user.config.agent.maxIterations, ceiling) },
    notes,
  };
}

export function isModelAllowed(model: string, policy: EffectivePolicy): boolean {
  return policy.models.allowed === null || policy.models.allowed.includes(model);
}
