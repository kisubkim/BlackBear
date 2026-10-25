// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { z } from 'zod';
import { LOG_LEVELS } from '@blackbear/telemetry';
import { AGENT_MODES, LEGACY_APPROVAL_MODES, legacyMode } from './modes.js';
import { ISOLATIONS } from './execution.js';
import { APPROVAL_RULES } from './approval.js';

/** OpenAI-compatible servers with known setup (`provider.server`). */
export const LLM_SERVERS = ['vllm', 'ollama', 'llama.cpp', 'openai-compatible'] as const;
export type LlmServer = (typeof LLM_SERVERS)[number];

/** Hard ceiling on agent iterations; no configuration can exceed it. */
export const HARD_MAX_ITERATIONS = 50;
export const DEFAULT_MAX_ITERATIONS = 8;
/** Hard ceiling on local session retention. */
export const HARD_MAX_RETENTION_DAYS = 3650;
export const DEFAULT_RETENTION_DAYS = 30;

const iterations = z.number().int().min(1).max(HARD_MAX_ITERATIONS);

const filePatterns = z.array(z.string().min(1).max(256)).default([]);

const port = z.number().int().min(1).max(65535);

const endpointRule = z
  .object({
    url: z.string().min(1),
    description: z.string().max(200).optional(),
  })
  .strict();

/**
 * Admin policy v1 (Phase 1). Still accepted; it is converted to v2 by
 * `convertV1`, which only ever produces an equal or narrower policy.
 */
export const AdminPolicyV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    network: z
      .object({
        allowedEndpoints: z.array(endpointRule).default([]),
        deniedHosts: z.array(z.string().min(1)).default([]),
        requireTls: z.boolean().default(false),
      })
      .strict()
      .default({}),
    models: z
      .object({
        // Omitted = any model served by an allowlisted endpoint.
        allowed: z.array(z.string().min(1)).optional(),
      })
      .strict()
      .default({}),
    tools: z
      .object({
        allowed: z.array(z.string().min(1)).default([]),
      })
      .strict()
      .default({}),
    execution: z
      .object({
        shell: z.literal('disabled').default('disabled'),
        untrustedTools: z.literal('disabled').default('disabled'),
      })
      .strict()
      .default({}),
    agent: z
      .object({ maxIterations: iterations.default(DEFAULT_MAX_ITERATIONS) })
      .strict()
      .default({}),
  })
  .strict();

export type AdminPolicyV1 = z.infer<typeof AdminPolicyV1Schema>;

const modelProfile = z
  .object({
    /** Most permissive mode this model may run in; older names (ask, code...) are mapped (ADR 0007). */
    maxMode: z.preprocess((v) => legacyMode(v), z.enum(AGENT_MODES).default('auto')),
    /** Subset of `tools.allowed`; omitted = all tools the policy allows. */
    tools: z.array(z.string().min(1)).optional(),
    maxIterations: iterations.optional(),
    /** Older files: approval-mode ceiling, folded into `maxMode` (the stricter wins). */
    maxApprovalMode: z.enum(LEGACY_APPROVAL_MODES).optional(),
  })
  .strict();

export type ModelProfileInput = z.infer<typeof modelProfile>;

/**
 * Admin policy v2. It contains only settings Blackbear enforces today; fields
 * for later phases (telemetry export, MCP, tool network allowlists, approval
 * rules for execute) are added when their enforcement lands, so the file never
 * promises a protection that does not exist.
 *
 * `modelProfiles` is also the model allowlist: a model is usable only if it has
 * its own profile or a `"*"` profile exists.
 */
export const AdminPolicyV2Schema = z
  .object({
    schemaVersion: z.literal(2),
    network: z
      .object({
        /** Traffic from Blackbear itself to LLM endpoints (enforced in-app, level L1). */
        model: z
          .object({
            allow: z.array(endpointRule).default([]),
            deny: z.array(z.string().min(1)).default([]),
            requireTls: z.boolean().default(false),
          })
          .strict()
          .default({}),
        /**
         * Traffic from child processes (ADR 0006). Enforced by an isolation (L2);
         * commands run without isolation are not filtered.
         */
        tools: z
          .object({
            mode: z.enum(['deny-all', 'allowlist']).default('deny-all'),
            /** Hosts reached through the allowlist proxy. */
            allow: z
              .array(
                z
                  .object({
                    host: z.string().min(1).max(253),
                    ports: z.array(port).min(1).default([443]),
                  })
                  .strict(),
              )
              .default([]),
            /** Ports of this machine's 127.0.0.1 passed into the isolation. */
            hostPorts: z.array(port).default([]),
          })
          .strict()
          .default({}),
      })
      .strict()
      .default({}),
    modelProfiles: z.record(z.string().min(1), modelProfile).default({}),
    tools: z
      .object({
        allowed: z.array(z.string().min(1)).default([]),
        shell: z.literal('disabled').default('disabled'),
        untrusted: z.literal('disabled').default('disabled'),
        /**
         * Approval ceiling per tool category. "allow" lets the mode decide
         * (auto-edit skips the question for writes, auto for everything);
         * "ask" always asks; "deny" refuses. Tools still have to be listed in
         * `allowed`, and commands need `execution.shell` (ADR 0007).
         */
        approval: z
          .object({
            read: z.enum(APPROVAL_RULES).default('allow'),
            write: z.enum(APPROVAL_RULES).default('allow'),
            /** git_commit; "allow" lets only the "auto" mode skip the question. */
            commit: z.enum(APPROVAL_RULES).default('allow'),
            /** run_command; "allow" lets only the "auto" mode skip the question. */
            execute: z.enum(APPROVAL_RULES).default('allow'),
          })
          .strict()
          .default({}),
        /** Older files: approval modes users may pick; replaced by `agent.modes`. */
        approvalModes: z.array(z.enum(LEGACY_APPROVAL_MODES)).optional(),
      })
      .strict()
      .default({}),
    /** Sensitive files, added to the built-in list (which cannot be removed). */
    files: z.object({ deny: filePatterns }).strict().default({}),
    /** Command execution (ADR 0006); off by default. */
    execution: z
      .object({
        shell: z.enum(['disabled', 'enabled']).default('disabled'),
        /** Where commands may run; "none" (no isolation) only when listed here. */
        isolation: z.array(z.enum(ISOLATIONS)).default(['wsl', 'linux']),
        wslDistro: z.string().min(1).max(100).optional(),
        /** Ceiling of what an isolated command may see and change; users may only narrow it. */
        sandbox: z
          .object({
            writable: z.array(z.string().min(1).max(256)).default(['.']),
            gitWritable: z.boolean().default(false),
            showHome: z.boolean().default(false),
            /** AppContainer: tool folders (Node, Python...) the container may read and run. */
            readable: z.array(z.string().min(1).max(260)).default([]),
          })
          .strict()
          .default({}),
      })
      .strict()
      .default({}),
    session: z
      .object({
        /** Whether conversations may be stored locally at all. */
        persistence: z.boolean().default(true),
        maxRetentionDays: z
          .number()
          .int()
          .min(1)
          .max(HARD_MAX_RETENTION_DAYS)
          .default(DEFAULT_RETENTION_DAYS),
      })
      .strict()
      .default({}),
    agent: z
      .object({
        maxIterations: iterations.default(DEFAULT_MAX_ITERATIONS),
        /** Modes users may pick (ADR 0007); Plan is always available. Omitted = all. */
        modes: z.array(z.enum(AGENT_MODES)).optional(),
      })
      .strict()
      .default({}),
  })
  .strict();

/** The normalized admin policy used by the resolver (always v2). */
export type AdminPolicy = z.infer<typeof AdminPolicyV2Schema>;

/**
 * v1 → v2. Every model gets the most restrictive mode (Plan); everything
 * else maps one to one. The result never allows anything v1 did not.
 */
export function convertV1(v1: AdminPolicyV1): AdminPolicy {
  const profiles: Record<string, ModelProfileInput> = {};
  for (const id of v1.models.allowed ?? ['*']) profiles[id] = { maxMode: 'plan' };
  return AdminPolicyV2Schema.parse({
    schemaVersion: 2,
    network: {
      model: {
        allow: v1.network.allowedEndpoints,
        deny: v1.network.deniedHosts,
        requireTls: v1.network.requireTls,
      },
    },
    modelProfiles: profiles,
    // v1 knew only reading; Plan's document writes stay off as well.
    tools: {
      allowed: v1.tools.allowed,
      approval: { write: 'deny', commit: 'deny', execute: 'deny' },
    },
    agent: { maxIterations: v1.agent.maxIterations },
  });
}

export type AdminPolicyParse =
  | { success: true; data: AdminPolicy; sourceVersion: 1 | 2 }
  | { success: false; error: z.ZodError };

/** Parses either schema version and returns a v2 policy. */
export function parseAdminPolicy(raw: unknown): AdminPolicyParse {
  const version = (raw as { schemaVersion?: unknown } | null)?.schemaVersion;
  if (version === 1) {
    const parsed = AdminPolicyV1Schema.safeParse(raw);
    return parsed.success
      ? { success: true, data: convertV1(parsed.data), sourceVersion: 1 }
      : { success: false, error: parsed.error };
  }
  const parsed = AdminPolicyV2Schema.safeParse(raw);
  return parsed.success
    ? { success: true, data: parsed.data, sourceVersion: 2 }
    : { success: false, error: parsed.error };
}

const ENV_NAME = /^[A-Z_][A-Z0-9_]*$/;

/**
 * Older user files kept the role (`mode`) and `approvalMode` apart; they
 * become one mode (ADR 0007). Code without an approval mode meant manual.
 */
function legacyAgentConfig(value: unknown): unknown {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return value;
  const { approvalMode, ...rest } = value as Record<string, unknown>;
  const mode = rest['mode'] ?? approvalMode;
  if (mode !== undefined) rest['mode'] = legacyMode(mode, approvalMode ?? 'manual');
  return rest;
}

/** User configuration (`~/.blackbear/config.json`). */
/** Names of saved connections (`/server`): short, file- and command-friendly. */
export const CONNECTION_NAME = /^[\p{L}\p{N}][\p{L}\p{N}._-]{0,39}$/u;

/**
 * A saved LLM server connection. Saving one never widens the policy: the
 * endpoint and model are checked against the admin policy every time it is used.
 */
const connectionSchema = z
  .object({
    server: z.enum(LLM_SERVERS).default('openai-compatible'),
    baseUrl: z.string().min(1),
    model: z.string().min(1).optional(),
    apiKeyEnv: z.string().regex(ENV_NAME, '환경 변수 이름 형식이어야 합니다').optional(),
    toolCalling: z.boolean().default(false),
    contextTokens: z.number().int().min(512).optional(),
  })
  .strict();

export type ConnectionConfig = z.infer<typeof connectionSchema>;

export const UserConfigSchema = z
  .object({
    /** Saved connections by name; `provider` is the one in use. */
    connections: z
      .record(
        z.string().regex(CONNECTION_NAME, '연결 이름은 글자·숫자·.-_ 40자 이내(공백 없음)'),
        connectionSchema,
      )
      .default({}),
    provider: z
      .object({
        type: z.enum(['openai-compatible', 'mock']).default('openai-compatible'),
        /**
         * Which OpenAI-compatible server this is. Only the label and setup hints
         * depend on it; every server is spoken to the same way.
         */
        server: z.enum(LLM_SERVERS).default('openai-compatible'),
        /** Name of the saved connection this provider came from (display only). */
        connection: z.string().regex(CONNECTION_NAME).optional(),
        baseUrl: z.string().min(1).optional(),
        model: z.string().min(1).optional(),
        timeoutMs: z.number().int().min(1_000).max(600_000).default(60_000),
        stream: z.boolean().default(true),
        toolCalling: z.boolean().default(false),
        // Name of the environment variable holding the API key; never the key itself.
        apiKeyEnv: z.string().regex(ENV_NAME, '환경 변수 이름 형식이어야 합니다').optional(),
        temperature: z.number().min(0).max(2).optional(),
        maxTokens: z.number().int().min(1).optional(),
        /** Reasoning effort for models that support it (e.g. gpt-oss on vLLM); omitted = server default. */
        reasoningEffort: z.enum(['low', 'medium', 'high']).optional(),
        /** Server context window in tokens; enables token budgeting. */
        contextTokens: z.number().int().min(512).optional(),
      })
      .strict()
      .default({}),
    agent: z.preprocess(
      legacyAgentConfig,
      z
        .object({
          /** Mode a session starts in; lowered to what the policy allows. */
          mode: z.enum(AGENT_MODES).default('manual'),
          maxIterations: iterations.default(DEFAULT_MAX_ITERATIONS),
          turnTimeoutMs: z.number().int().min(1_000).max(3_600_000).default(300_000),
          maxContextChars: z.number().int().min(1_000).default(120_000),
          systemPrompt: z.string().max(20_000).optional(),
        })
        .strict()
        .default({}),
    ),
    session: z
      .object({
        enabled: z.boolean().default(true),
        retentionDays: z
          .number()
          .int()
          .min(1)
          .max(HARD_MAX_RETENTION_DAYS)
          .default(DEFAULT_RETENTION_DAYS),
      })
      .strict()
      .default({}),
    ui: z
      .object({
        /**
         * Capture the mouse in the full-screen TUI (wheel scrolls the conversation,
         * clicks pick list items). Native text selection then needs Shift+drag.
         */
        mouse: z.boolean().default(true),
        /** Print the conversation to the normal screen when the TUI exits. */
        printTranscriptOnExit: z.boolean().default(true),
        /** Show answers formatted as Markdown (headings, lists, tables, code); /raw switches it. */
        markdown: z.boolean().default(true),
        /** Show the state in the terminal (tab) title: a spinner while working. */
        terminalTitle: z.boolean().default(true),
      })
      .strict()
      .default({}),
    logging: z
      .object({
        level: z.enum(LOG_LEVELS).default('info'),
        dir: z.string().min(1).optional(),
      })
      .strict()
      .default({}),
    restrictions: z
      .object({
        // When set, only these endpoints (each must also be admin-allowed) are usable.
        allowedEndpoints: z.array(z.string().min(1)).optional(),
        disabledTools: z.array(z.string().min(1)).default([]),
        /** More sensitive-file patterns (added to the admin and built-in lists). */
        deniedFiles: filePatterns,
        /** Stricter approval rules; a rule looser than the admin's is ignored. */
        approval: z
          .object({
            read: z.enum(APPROVAL_RULES).optional(),
            write: z.enum(APPROVAL_RULES).optional(),
            commit: z.enum(APPROVAL_RULES).optional(),
            execute: z.enum(APPROVAL_RULES).optional(),
          })
          .strict()
          .default({}),
      })
      .strict()
      .default({}),
    /** Command execution choices (`/sandbox`), within what the admin policy allows. */
    execution: z
      .object({
        isolation: z.enum(ISOLATIONS).optional(),
        sandbox: z
          .object({
            writable: z.array(z.string().min(1).max(256)).optional(),
            gitWritable: z.boolean().optional(),
            showHome: z.boolean().optional(),
          })
          .strict()
          .default({}),
        network: z.enum(['deny-all', 'allowlist']).optional(),
      })
      .strict()
      .default({}),
  })
  .strict();

export type UserConfig = z.infer<typeof UserConfigSchema>;

export interface SchemaIssue {
  path: string;
  message: string;
}

/** Issue list without input values, so invalid secrets never reach logs or output. */
export function describeIssues(error: z.ZodError): SchemaIssue[] {
  return error.issues.map((issue) => ({
    path: issue.path.length > 0 ? issue.path.join('.') : '(root)',
    message: issue.message,
  }));
}
