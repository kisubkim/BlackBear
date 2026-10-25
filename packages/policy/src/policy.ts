// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { stricterRule } from './approval.js';
import type { ApprovalRule, ApprovalRules } from './approval.js';
import { APPROVAL_MODES } from './approval-mode.js';
import type { ApprovalMode } from './approval-mode.js';
import { BUILTIN_SENSITIVE_PATTERNS, filePatternIssue } from './files.js';
import { endpointMatches, formatEndpoint, hostIsDenied, parseEndpoint } from './endpoint.js';
import type { EndpointPolicy, NormalizedEndpoint } from './endpoint.js';
import { EXECUTION_DISABLED, resolveExecution } from './execution.js';
import type { ExecutionPolicy } from './execution.js';
import { AGENT_MODES, IMPLEMENTED_MODES, modeRank } from './modes.js';
import type { AgentMode } from './modes.js';
import { DEFAULT_MAX_ITERATIONS, DEFAULT_RETENTION_DAYS, HARD_MAX_ITERATIONS } from './schema.js';
import type { AdminPolicy, UserConfig } from './schema.js';

/**
 * Policy precedence (highest first). Resolution is deterministic: inputs are
 * de-duplicated and sorted, so the order of entries in a file never matters.
 *
 * 1. Built-in locks   - shell execution and untrusted tools are disabled and
 *                       cannot be enabled by any file.
 * 2. Admin policy     - the ceiling. Within it, deny beats allow. If the admin
 *                       file is present but invalid, everything falls back to
 *                       the built-in baseline (fail closed).
 * 3. Model profile    - per-model ceiling inside the admin policy (mode, tools,
 *                       iterations). A model without a profile is not usable.
 * 4. Agent mode       - limits tool categories (see modes.ts).
 * 5. User config      - may only narrow: allowlist entries must lie inside an
 *                       admin entry, tools can only be disabled, limits can only
 *                       be lowered. Anything broader is dropped with a note.
 * 6. Built-in base    - default deny: no endpoints, no tools, no models.
 */

export type SourceStatus = 'loaded' | 'absent' | 'invalid';

export interface PolicySource {
  status: SourceStatus;
  path: string;
  /** True when the admin path came from the developer override env var. */
  override?: boolean;
  /** Schema version of the loaded file (1 is converted to 2). */
  schemaVersion?: 1 | 2;
}

export type PolicyNoteKind =
  | 'admin_invalid_fail_closed'
  | 'admin_absent_default_deny'
  | 'admin_v1_converted'
  | 'admin_entry_invalid'
  | 'admin_entry_denied_host'
  | 'profile_tool_not_allowed'
  | 'user_entry_invalid'
  | 'user_entry_outside_admin'
  | 'user_limit_capped'
  | 'user_rule_ignored';

export interface PolicyNote {
  kind: PolicyNoteKind;
  detail: string;
}

export interface ModelProfile {
  maxMode: AgentMode;
  /** Tools this model may use; always a subset of `tools.allowed`. */
  tools: readonly string[];
  maxIterations: number;
  /** Most permissive approval mode this model may run in. */
  maxApprovalMode: ApprovalMode;
}

export interface EffectivePolicy {
  sources: { admin: PolicySource; user: PolicySource };
  /** Model traffic: Blackbear → LLM endpoints. */
  network: EndpointPolicy;

  models: {
    /** Explicitly profiled model IDs, or null when a "*" profile admits any model. */
    allowed: readonly string[] | null;
    profiles: Readonly<Record<string, ModelProfile>>;
  };
  tools: { allowed: readonly string[] };
  /** Command execution and child-process network (ADR 0006). */
  execution: ExecutionPolicy;
  /** Sensitive-file patterns: built-in, then admin, then user additions. */
  files: { deny: readonly string[]; builtinCount: number };
  /** Approval rule per tool category (see approval.ts). */
  approval: ApprovalRules;
  /** Approval modes the admin lets users pick; always contains "manual". */
  approvalModes: readonly ApprovalMode[];
  agent: { maxIterations: number };
  session: { persistence: boolean; retentionDays: number; maxRetentionDays: number };
  notes: readonly PolicyNote[];
}

export interface ResolveInput {
  admin: { source: PolicySource; policy: AdminPolicy | null };
  user: { source: PolicySource; config: UserConfig };
  /** Which isolations can run here; defaults to the current platform (tests set it). */
  platform?: NodeJS.Platform;
}

function sortedUnique(values: Iterable<string>): string[] {
  return [...new Set(values)].sort();
}

function sortEndpoints(list: NormalizedEndpoint[]): NormalizedEndpoint[] {
  const byKey = new Map(list.map((e) => [formatEndpoint(e), e]));
  return [...byKey.keys()].sort().map((k) => byKey.get(k) as NormalizedEndpoint);
}

/**
 * Built-in patterns plus valid admin and user additions. Invalid entries are
 * dropped with a note; the built-in list always stays.
 */
function filePolicy(
  admin: readonly string[],
  user: readonly string[],
  notes: PolicyNote[],
): EffectivePolicy['files'] {
  const valid = (list: readonly string[], kind: PolicyNoteKind): string[] =>
    list.filter((p) => {
      const issue = filePatternIssue(p);
      if (issue) notes.push({ kind, detail: `files: ${p.slice(0, 80)} (${issue})` });
      return issue === null;
    });
  const extra = sortedUnique([
    ...valid(admin, 'admin_entry_invalid'),
    ...valid(user, 'user_entry_invalid'),
  ]).filter((p) => !BUILTIN_SENSITIVE_PATTERNS.includes(p));
  return {
    deny: [...BUILTIN_SENSITIVE_PATTERNS, ...extra],
    builtinCount: BUILTIN_SENSITIVE_PATTERNS.length,
  };
}

/** The admin rule, made stricter by the user's; a looser user rule is ignored with a note. */
function approvalRule(
  category: string,
  admin: ApprovalRule,
  user: ApprovalRule | undefined,
  notes: PolicyNote[],
): ApprovalRule {
  if (user === undefined) return admin;
  const combined = stricterRule(admin, user);
  if (combined !== user) {
    notes.push({
      kind: 'user_rule_ignored',
      detail: `approval.${category}: ${user} → ${admin} (관리자 정책보다 느슨함)`,
    });
  }
  return combined;
}

function sessionPolicy(user: UserConfig, persistence: boolean, maxRetentionDays: number) {
  return {
    persistence: persistence && user.session.enabled,
    retentionDays: Math.min(user.session.retentionDays, maxRetentionDays),
    maxRetentionDays,
  };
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
    // Local session storage involves no network access, so it keeps working
    // under default deny, limited to the default retention.
    return {
      sources,
      network: { allowedEndpoints: [], deniedHosts: [], requireTls: false },
      models: { allowed: [], profiles: {} },
      tools: { allowed: [] },
      execution: EXECUTION_DISABLED,
      files: filePolicy([], user.config.restrictions.deniedFiles, notes),
      approval: { read: 'deny', write: 'deny', commit: 'deny', execute: 'deny' },
      approvalModes: ['manual'],
      agent: { maxIterations: Math.min(user.config.agent.maxIterations, DEFAULT_MAX_ITERATIONS) },
      session: sessionPolicy(user.config, true, DEFAULT_RETENTION_DAYS),
      notes,
    };
  }

  const policy = admin.policy;
  if (admin.source.schemaVersion === 1) {
    notes.push({
      kind: 'admin_v1_converted',
      detail: 'schemaVersion 1 정책을 v2로 변환했습니다(모든 모델 최대 모드: ask)',
    });
  }
  const deniedHosts = sortedUnique(policy.network.model.deny.map((h) => h.toLowerCase()));

  // Level 2: admin allowlist minus admin deny list.
  const adminEndpoints: NormalizedEndpoint[] = [];
  for (const rule of policy.network.model.allow) {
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

  // Level 5: user may only narrow the endpoint list.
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
  const maxIterations = Math.min(user.config.agent.maxIterations, ceiling);

  // Level 3: model profiles, each bounded by the global tool list and limits.
  const profiles: Record<string, ModelProfile> = {};
  for (const id of Object.keys(policy.modelProfiles).sort()) {
    const input = policy.modelProfiles[id];
    if (!input) continue;
    const requested = input.tools ?? tools;
    for (const t of requested) {
      if (!policy.tools.allowed.includes(t)) {
        notes.push({ kind: 'profile_tool_not_allowed', detail: `${id}: ${t}` });
      }
    }
    profiles[id] = {
      maxMode: input.maxMode,
      tools: sortedUnique(requested.filter((t) => tools.includes(t))),
      maxIterations: Math.min(input.maxIterations ?? maxIterations, maxIterations),
      maxApprovalMode: input.maxApprovalMode ?? 'auto',
    };
  }
  const explicit = Object.keys(profiles).filter((k) => k !== '*');

  if (user.config.session.retentionDays > policy.session.maxRetentionDays) {
    notes.push({
      kind: 'user_limit_capped',
      detail: `session.retentionDays ${user.config.session.retentionDays} → ${policy.session.maxRetentionDays}`,
    });
  }

  return {
    sources,
    network: {
      allowedEndpoints: sortEndpoints(allowedEndpoints),
      deniedHosts,
      requireTls: policy.network.model.requireTls,
    },
    models: { allowed: '*' in profiles ? null : explicit, profiles },
    tools: { allowed: tools },
    execution: resolveExecution(
      {
        admin: {
          shell: policy.execution.shell,
          isolation: policy.execution.isolation,
          wslDistro: policy.execution.wslDistro,
          sandbox: policy.execution.sandbox,
          network: policy.network.tools,
        },
        user: {
          isolation: user.config.execution.isolation,
          sandbox: user.config.execution.sandbox,
          network: user.config.execution.network,
        },
        platform: input.platform ?? process.platform,
      },
      notes,
    ),
    files: filePolicy(policy.files.deny, user.config.restrictions.deniedFiles, notes),
    approval: {
      read: approvalRule(
        'read',
        policy.tools.approval.read,
        user.config.restrictions.approval.read,
        notes,
      ),
      write: approvalRule(
        'write',
        policy.tools.approval.write,
        user.config.restrictions.approval.write,
        notes,
      ),
      commit: approvalRule(
        'commit',
        policy.tools.approval.commit,
        user.config.restrictions.approval.commit,
        notes,
      ),
      execute: approvalRule(
        'execute',
        policy.tools.approval.execute,
        user.config.restrictions.approval.execute,
        notes,
      ),
    },
    approvalModes: APPROVAL_MODES.filter(
      (m) => m === 'manual' || policy.tools.approvalModes.includes(m),
    ),
    agent: { maxIterations },
    session: sessionPolicy(
      user.config,
      policy.session.persistence,
      policy.session.maxRetentionDays,
    ),
    notes,
  };
}

/** The profile governing `model`: its own entry, else "*", else null (model not allowed). */
export function modelProfileFor(model: string, policy: EffectivePolicy): ModelProfile | null {
  return policy.models.profiles[model] ?? policy.models.profiles['*'] ?? null;
}

export function isModelAllowed(model: string, policy: EffectivePolicy): boolean {
  return modelProfileFor(model, policy) !== null;
}

/** Profile used when no model profile applies (e.g. the offline mock provider): no tools, Ask only. */
export function fallbackProfile(policy: EffectivePolicy): ModelProfile {
  return {
    maxMode: 'ask',
    tools: [],
    maxIterations: policy.agent.maxIterations,
    maxApprovalMode: 'manual',
  };
}

/**
 * Modes a model can use right now: up to the profile's `maxMode`, and only
 * modes implemented in this build.
 */
export function availableModes(profile: ModelProfile): AgentMode[] {
  return AGENT_MODES.filter(
    (m) => modeRank(m) <= modeRank(profile.maxMode) && IMPLEMENTED_MODES.includes(m),
  );
}

/** The requested mode if available, otherwise the most capable available one below it. */
export function effectiveMode(requested: AgentMode, profile: ModelProfile): AgentMode {
  const available = availableModes(profile);
  const allowed = available.filter((m) => modeRank(m) <= modeRank(requested));
  return allowed.at(-1) ?? 'ask';
}
