// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { UPDATES_OFF, resolveUpdates } from './updates.js';
import { MCP_OFF, resolveMcp } from './mcp.js';
import type { McpPolicy } from './mcp.js';
import type { UpdatePolicy } from './updates.js';
import { APPROVAL_CATEGORIES, stricterRule } from './approval.js';
import type { ApprovalRule, ApprovalRules } from './approval.js';
import { BUILTIN_SENSITIVE_PATTERNS, filePatternIssue } from './files.js';
import {
  endpointMatches,
  evaluateEndpoint,
  formatEndpoint,
  hostIsDenied,
  parseEndpoint,
} from './endpoint.js';
import type { EndpointPolicy, NormalizedEndpoint } from './endpoint.js';
import { EXECUTION_DISABLED, resolveExecution } from './execution.js';
import { WEB_DISABLED, resolveWeb } from './web.js';
import type { WebPolicy } from './web.js';
import { TELEMETRY_OFF, resolveLogging, resolveTelemetry } from './observability.js';
import type { LoggingPolicy, TelemetryPolicy } from './observability.js';
import type { ExecutionPolicy } from './execution.js';
import { AGENT_MODES } from './modes.js';
import type { AgentMode } from './modes.js';
import {
  ADMIN_SCHEMA_VERSION,
  DEFAULT_LOG_RETENTION_DAYS,
  DEFAULT_RETENTION_DAYS,
  HARD_MAX_ITERATIONS,
} from './schema.js';
import type { AdminPolicy, UserConfig } from './schema.js';
import type { SKILL_SOURCES } from './schema.js';

export type SkillSource = (typeof SKILL_SOURCES)[number];

/**
 * Model-call limits (ADR 0020): none unless someone sets one. The admin value
 * is the ceiling; the user's own value can only lower it (or set one where
 * the admin set none). null = not counted.
 */
export function iterationLimits(
  admin: number | undefined,
  user: number | undefined,
  notes: PolicyNote[],
): Omit<EffectivePolicy['agent'], 'askToContinue' | 'systemPrompt' | 'subagents' | 'tasks'> {
  const ceiling = admin === undefined ? null : Math.min(admin, HARD_MAX_ITERATIONS);
  if (user === undefined) return { maxIterations: ceiling, adminMaxIterations: ceiling };
  if (ceiling !== null && user > ceiling) {
    notes.push({ kind: 'user_limit_capped', detail: `agent.maxIterations ${user} → ${ceiling}` });
  }
  return {
    maxIterations: ceiling === null ? user : Math.min(user, ceiling),
    adminMaxIterations: ceiling,
    userMaxIterations: user,
  };
}

/** The smaller of two limits, where null (or undefined) means none. */
export function lowerLimit(a: number | null, b: number | null | undefined): number | null {
  if (b === undefined || b === null) return a;
  return a === null ? b : Math.min(a, b);
}

/** The question tool that is on by default (ADR 0019). */
export const ASK_USER_TOOL = 'ask_user';

/** Reads skills (ADR 0029); on while any skill folder is allowed, never listed by hand. */
export const USE_SKILL_TOOL = 'use_skill';

/** Brings writing sub-agents' changes in (ADR 0026); never listed by hand. */
export const APPLY_CHANGES_TOOL = 'apply_changes';
const WRITE_TOOLS = ['edit_file', 'create_file'];

/** Sub-agent settings (ADR 0024); the user may only lower `maxParallel`. */
export interface SubagentPolicy {
  maxParallel: number;
  maxTasks: number;
  maxIterations: number;
  /** null = the agent's own model. */
  model: string | null;
}

export function resolveSubagents(
  admin: AdminPolicy['agent']['subagents'] | undefined,
  user: number | undefined,
  notes: PolicyNote[],
): SubagentPolicy {
  const a = admin ?? { maxParallel: 3, maxTasks: 6, maxIterations: 20 };
  if (user !== undefined && user > a.maxParallel) {
    notes.push({
      kind: 'user_limit_capped',
      detail: `agent.subagents.maxParallel ${user} → ${a.maxParallel}`,
    });
  }
  return {
    maxParallel: user === undefined ? a.maxParallel : Math.min(user, a.maxParallel),
    maxTasks: a.maxTasks,
    maxIterations: Math.min(a.maxIterations, HARD_MAX_ITERATIONS),
    model: a.model ?? null,
  };
}

/** Background tasks at once (ADR 0025): the admin's value, lowered by the user's; 0 = off. */
export function resolveTasks(
  admin: number | undefined,
  user: number | undefined,
  notes: PolicyNote[],
): { maxParallel: number } {
  const ceiling = admin ?? 0;
  if (user !== undefined && user > ceiling) {
    notes.push({
      kind: 'user_limit_capped',
      detail: `agent.tasks.maxParallel ${user} → ${ceiling}`,
    });
  }
  return { maxParallel: user === undefined ? ceiling : Math.min(user, ceiling) };
}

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
 * 4. Mode             - limits tool categories and what proceeds without a
 *                       question (see modes.ts).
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
  /** The person's own policy in personal mode (ADR 0033), not a company's. */
  personal?: boolean;
  /** Schema version of the loaded file (older versions are converted to the current one). */
  schemaVersion?: 1 | 2 | 3;
  /** Set for a signed policy that passed verification (ADR 0012). */
  signed?: {
    kid: string;
    policyVersion: number;
    expiresAt: string;
    /** Where it came from: the policy folder, or the copy fetched from the policy server (ADR 0016). */
    origin?: 'file' | 'remote';
  };
}

export type PolicyNoteKind =
  | 'admin_invalid_fail_closed'
  | 'admin_absent_default_deny'
  | 'admin_converted'
  | 'admin_entry_invalid'
  | 'admin_entry_denied_host'
  | 'admin_default_not_allowed'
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
  /** Most permissive mode this model may run in. */
  maxMode: AgentMode;
  /** Tools this model may use; always a subset of `tools.allowed`. */
  tools: readonly string[];
  /** Model calls per request for this model; null = not counted. */
  maxIterations: number | null;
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
  /** Web search and page fetching (ADR 0009). */
  web: WebPolicy;
  /** Sensitive-file patterns: built-in, then admin, then user additions. */
  files: { deny: readonly string[]; builtinCount: number };
  /** Approval rule per tool category (see approval.ts). */
  approval: ApprovalRules;
  /** Modes the admin lets users pick; always contains "plan". */
  modes: readonly AgentMode[];
  agent: {
    /** Model calls per request: the admin limit, lowered by the user's setting; null = not counted. */
    maxIterations: number | null;
    /** The admin limit, capped by HARD_MAX_ITERATIONS; null = none. */
    adminMaxIterations: number | null;
    /** The user's own lower limit, if set. */
    userMaxIterations?: number;
    /** Ask to go on when an interactive turn reaches the limit (admin `agent.askToContinue`). */
    askToContinue: boolean;
    /** The company's system prompt (admin agent.systemPrompt, ADR 0030); null without one. */
    systemPrompt: string | null;
    /** Read-only helpers run side by side (`delegate_tasks`, ADR 0024). */
    subagents: SubagentPolicy;
    /** Background tasks (`/task`, ADR 0025); 0 = off. */
    tasks: { maxParallel: number };
  };
  session: { persistence: boolean; retentionDays: number; maxRetentionDays: number };
  /** Files pasted with Alt+V. */
  attachments: { outsideWorkspace: boolean; maxTextBytes: number };
  /** Local log files (ADR 0011). */
  logging: LoggingPolicy;
  /** Where traces and metrics go; nowhere unless the admin names a collector (ADR 0011). */
  telemetry: TelemetryPolicy;
  /** Update checks and installs; off unless the admin names a mirror (ADR 0015). */
  updates: UpdatePolicy;
  /** MCP servers whose tools may be offered (ADR 0035). */
  mcp: McpPolicy;
  /** The admin's starting LLM server (ADR 0027); null without one. */
  defaultProvider: DefaultProvider | null;
  /** Skill folders read and skills left out (ADR 0029); no sources = skills off. */
  skills: {
    sources: readonly SkillSource[];
    disabled: readonly string[];
    /** SHA-256 of the company skills.zip the signed policy names (ADR 0038), or null. */
    zipSha256: string | null;
  };
  notes: readonly PolicyNote[];
}

/** `defaults.provider` of the admin policy. */
export type DefaultProvider = NonNullable<AdminPolicy['defaults']['provider']>;

export interface ResolveInput {
  admin: {
    source: PolicySource;
    policy: AdminPolicy | null;
    /** policy-signing.json's update mirror (ADR 0028). */
    signingUpdates?: { source: string; keys: readonly { kid: string; publicKey: string }[] };
  };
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

/** Admin rules per category, each made stricter by the user's (never looser). */
function approvalRules(policy: AdminPolicy, user: UserConfig, notes: PolicyNote[]): ApprovalRules {
  const rules: Partial<Record<(typeof APPROVAL_CATEGORIES)[number], ApprovalRule>> = {};
  for (const category of APPROVAL_CATEGORIES) {
    rules[category] = approvalRule(
      category,
      policy.modes.approval[category],
      user.restrictions.approval[category],
      notes,
    );
  }
  return rules;
}

/** Modes the admin lets users pick, in order; Plan is always included. */
function adminModes(policy: AdminPolicy): AgentMode[] {
  return AGENT_MODES.filter((m) => m === 'plan' || policy.modes.allowed.includes(m));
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
      web: WEB_DISABLED,
      files: filePolicy([], user.config.restrictions.deniedFiles, notes),
      approval: { read: 'deny', write: 'deny', commit: 'deny', execute: 'deny', network: 'deny' },
      modes: ['plan'],
      // Without an admin policy nothing runs; a turn is not offered to go on.
      agent: {
        ...iterationLimits(undefined, user.config.agent.maxIterations, notes),
        askToContinue: false,
        systemPrompt: null,
        subagents: resolveSubagents(undefined, user.config.agent.subagents.maxParallel, notes),
        tasks: { maxParallel: 0 },
      },
      session: sessionPolicy(user.config, true, DEFAULT_RETENTION_DAYS),
      logging: resolveLogging(user.config.logging, DEFAULT_LOG_RETENTION_DAYS, notes),
      telemetry: TELEMETRY_OFF,
      updates: UPDATES_OFF,
      mcp: MCP_OFF,
      defaultProvider: null,
      // Without an admin policy, no skills (default deny).
      skills: { sources: [], disabled: [], zipSha256: null },
      // Without an admin policy, only files inside the workspace.
      attachments: {
        outsideWorkspace: false,
        maxTextBytes: user.config.attachments.maxTextKB * 1024,
      },
      notes,
    };
  }

  const policy = admin.policy;
  const version = admin.source.schemaVersion;
  if (version !== undefined && version < ADMIN_SCHEMA_VERSION) {
    notes.push({
      kind: 'admin_converted',
      detail: `schemaVersion ${version} 정책을 v${ADMIN_SCHEMA_VERSION}로 읽었습니다(같은 의미로 변환, \`blackbear policy check <파일>\`로 새 형식 확인)`,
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

  // The user's own system prompt is no longer used (ADR 0030).
  if (user.config.agent.systemPrompt !== undefined) {
    notes.push({
      kind: 'user_rule_ignored',
      detail:
        'agent.systemPrompt: 사용자 시스템 프롬프트는 쓰지 않습니다(흑곰 기본 + 관리자 정책의 회사 프롬프트만)',
    });
  }
  const disabled = new Set(user.config.restrictions.disabledTools);
  // ask_user is on unless the admin turns it off (ADR 0019); the user may still disable it.
  const askUser = policy.tools.askUser ? [ASK_USER_TOOL] : [];
  // apply_changes goes with writing sub-agents (ADR 0026): delegation plus a file-writing tool.
  const canApply = (list: readonly string[]): boolean =>
    list.includes('delegate_tasks') && WRITE_TOOLS.some((t) => list.includes(t));
  const applyChanges = canApply(policy.tools.allowed) ? [APPLY_CHANGES_TOOL] : [];
  // Skills: the admin's sources, narrowed by the user's (ADR 0029).
  const userSources = user.config.skills.sources;
  const skillSources = policy.skills.sources.filter(
    (s, i, all) => all.indexOf(s) === i && (userSources === undefined || userSources.includes(s)),
  );
  const useSkill = skillSources.length > 0 ? [USE_SKILL_TOOL] : [];
  const isAuto = (t: string): boolean =>
    t === ASK_USER_TOOL || t === APPLY_CHANGES_TOOL || t === USE_SKILL_TOOL;
  const adminTools = [
    ...policy.tools.allowed.filter((t) => !isAuto(t)),
    ...askUser,
    ...applyChanges,
    ...useSkill,
  ];
  const tools = sortedUnique(adminTools.filter((t) => !disabled.has(t)));

  const agent = {
    ...iterationLimits(policy.agent.maxIterations, user.config.agent.maxIterations, notes),
    askToContinue: policy.agent.askToContinue,
    systemPrompt: policy.agent.systemPrompt?.trim() ? policy.agent.systemPrompt.trim() : null,
    subagents: resolveSubagents(
      policy.agent.subagents,
      user.config.agent.subagents.maxParallel,
      notes,
    ),
    tasks: resolveTasks(policy.agent.tasks.maxParallel, user.config.agent.tasks.maxParallel, notes),
  };
  const { maxIterations } = agent;

  // Level 3: model profiles, each bounded by the global tool list and limits.
  const profiles: Record<string, ModelProfile> = {};
  for (const id of Object.keys(policy.modelProfiles).sort()) {
    const input = policy.modelProfiles[id];
    if (!input) continue;
    // A profile with its own tool list still gets ask_user while it is on.
    const requested = input.tools
      ? [
          ...input.tools.filter((t) => t !== APPLY_CHANGES_TOOL && t !== USE_SKILL_TOOL),
          ...askUser,
          ...useSkill,
          ...(canApply(input.tools) ? applyChanges : []),
        ]
      : tools;
    for (const t of requested) {
      if (!adminTools.includes(t)) {
        notes.push({ kind: 'profile_tool_not_allowed', detail: `${id}: ${t}` });
      }
    }
    profiles[id] = {
      maxMode: input.maxMode,
      tools: sortedUnique(requested.filter((t) => tools.includes(t))),
      maxIterations: lowerLimit(maxIterations, input.maxIterations),
    };
  }
  const explicit = Object.keys(profiles).filter((k) => k !== '*');

  if (user.config.session.retentionDays > policy.session.maxRetentionDays) {
    notes.push({
      kind: 'user_limit_capped',
      detail: `session.retentionDays ${user.config.session.retentionDays} → ${policy.session.maxRetentionDays}`,
    });
  }

  const network: EndpointPolicy = {
    allowedEndpoints: sortEndpoints(allowedEndpoints),
    deniedHosts,
    requireTls: policy.network.model.requireTls,
  };
  // The starting server must itself be allowed; otherwise it is dropped and reported.
  let defaultProvider = policy.defaults.provider ?? null;
  if (defaultProvider && !evaluateEndpoint(defaultProvider.baseUrl, network).allowed) {
    notes.push({
      kind: 'admin_default_not_allowed',
      detail: `defaults.provider.baseUrl ${defaultProvider.baseUrl}: network.model 허용 목록 밖이라 쓰지 않음`,
    });
    defaultProvider = null;
  }

  return {
    sources,
    network,
    models: { allowed: '*' in profiles ? null : explicit, profiles },
    tools: { allowed: tools },
    web: resolveWeb(policy.web, notes),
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
          unlisted: user.config.execution.unlisted,
        },
        platform: input.platform ?? process.platform,
      },
      notes,
    ),
    files: filePolicy(policy.files.deny, user.config.restrictions.deniedFiles, notes),
    approval: approvalRules(policy, user.config, notes),
    modes: adminModes(policy),
    agent,
    session: sessionPolicy(
      user.config,
      policy.session.persistence,
      policy.session.maxRetentionDays,
    ),
    logging: resolveLogging(user.config.logging, policy.logging.maxRetentionDays, notes),
    telemetry: resolveTelemetry(
      policy.telemetry,
      { requireTls: policy.network.model.requireTls, deniedHosts },
      user.config.telemetry.export,
      notes,
    ),
    attachments: {
      outsideWorkspace: policy.attachments.outsideWorkspace,
      maxTextBytes:
        Math.min(user.config.attachments.maxTextKB, policy.attachments.maxTextKB) * 1024,
    },
    updates: resolveUpdates(
      policy.updates,
      user.config.updates,
      { requireTls: policy.network.model.requireTls, deniedHosts },
      notes,
      admin.signingUpdates,
    ),
    mcp: resolveMcp(
      policy.mcp,
      user.config.mcp,
      { requireTls: policy.network.model.requireTls, deniedHosts },
      notes,
      input.platform ?? process.platform,
    ),
    defaultProvider,
    skills: {
      // Personal mode (ADR 0033): no company, so no company skills.
      sources:
        admin.source.personal === true ? skillSources.filter((s) => s !== 'admin') : skillSources,
      disabled: user.config.skills.disabled,
      zipSha256: admin.source.personal === true ? null : (policy.skills.zipSha256 ?? null),
    },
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

/** Profile used when no model profile applies (e.g. the offline mock provider): no tools, Plan only. */
export function fallbackProfile(policy: EffectivePolicy): ModelProfile {
  return { maxMode: 'plan', tools: [], maxIterations: policy.agent.maxIterations };
}
