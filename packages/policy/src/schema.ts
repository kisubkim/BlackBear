// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { z } from 'zod';
import { LOG_LEVELS } from '@blackbear/telemetry';
import { AGENT_MODES, legacyMode } from './modes.js';
import { ISOLATIONS } from './execution.js';
import { APPROVAL_RULES } from './approval.js';
import { updatesAdminSchema } from './updates.js';
import { mcpAdminSchema, mcpUserSchema } from './mcp.js';

/** OpenAI-compatible servers with known setup (`provider.server`). */
export const LLM_SERVERS = ['vllm', 'ollama', 'llama.cpp', 'openai-compatible'] as const;

/** Where skills come from (ADR 0029): the policy folder, ~/.blackbear, the workspace. */
export const SKILL_SOURCES = ['admin', 'user', 'project'] as const;
export type LlmServer = (typeof LLM_SERVERS)[number];

/** Hard ceiling on agent iterations; no configuration can exceed it. */
/** Time limit of one request (user setting `agent.turnTimeoutMs`, `/config timeout`). */
export const DEFAULT_TURN_TIMEOUT_MS = 30 * 60_000;
/** Highest model-call limit that can be set for one request. */
export const HARD_MAX_ITERATIONS = 200;

/** Hard ceiling on local session retention. */
export const HARD_MAX_RETENTION_DAYS = 3650;
export const DEFAULT_RETENTION_DAYS = 30;
/** Local log files are kept this long unless the admin or user says otherwise (ADR 0011). */
export const DEFAULT_LOG_RETENTION_DAYS = 30;
export const DEFAULT_LOG_FILE_MB = 20;

export const iterations = z.number().int().min(1).max(HARD_MAX_ITERATIONS);

/** Ceilings of the sub-agent settings (ADR 0024). */
export const MAX_SUBAGENTS_PARALLEL = 8;
export const MAX_SUBAGENT_TASKS = 16;
/** Ceiling of background tasks running at once (ADR 0025). */
export const MAX_TASKS_PARALLEL = 8;

export const filePatterns = z.array(z.string().min(1).max(256)).default([]);

const port = z.number().int().min(1).max(65535);

const ENV_NAME = /^[A-Z_][A-Z0-9_]*$/;
/** HTTP header names (letters, digits and dashes). */
const HEADER_NAME = /^[A-Za-z0-9-]{1,64}$/;

export const endpointRule = z
  .object({
    url: z.string().min(1),
    description: z.string().max(200).optional(),
  })
  .strict();

/** Traffic from Blackbear itself to LLM endpoints (enforced in-app, level L1). */
export const modelNetworkSchema = z
  .object({
    allow: z.array(endpointRule).default([]),
    deny: z.array(z.string().min(1)).default([]),
    requireTls: z.boolean().default(false),
  })
  .strict();

/**
 * Traffic from child processes (ADR 0006). Enforced by an isolation (L2);
 * commands run without isolation are not filtered.
 */
export const toolNetworkSchema = z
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
    /**
     * A host the allowlist does not name (ADR 0021 §3): refused without a
     * question ("deny", default), or asked once per host ("ask"; refused
     * where nobody can answer). Only with mode "allowlist" in WSL or Linux.
     */
    unlisted: z.enum(['deny', 'ask']).default('deny'),
  })
  .strict();

/** Sensitive files, added to the built-in list (which cannot be removed). */
export const filesSchema = z.object({ deny: filePatterns }).strict();

/** Command execution (ADR 0006); off by default. */
export const executionSchema = z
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
  .strict();

export const sessionSchema = z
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
  .strict();

/** Local log files (ADR 0011): the longest a user may keep them. */
export const loggingAdminSchema = z
  .object({
    maxRetentionDays: z
      .number()
      .int()
      .min(1)
      .max(HARD_MAX_RETENTION_DAYS)
      .default(DEFAULT_LOG_RETENTION_DAYS),
  })
  .strict();

/**
 * Traces and metrics sent to an OpenTelemetry collector (ADR 0011). Without
 * `otlp` nothing leaves the PC. Only allow-listed attributes are sent: ids,
 * counts, times and names, never prompts, code or tool output.
 */
export const telemetrySchema = z
  .object({
    otlp: z
      .object({
        /** Collector base URL (OTLP/HTTP JSON), e.g. "https://otel.corp.local:4318". */
        endpoint: z.string().min(1).max(500),
        /** Request headers taken from environment variables (e.g. an access token). */
        headersEnv: z
          .record(
            z.string().regex(HEADER_NAME),
            z.string().regex(ENV_NAME, '환경 변수 이름 형식이어야 합니다'),
          )
          .default({}),
        timeoutMs: z.number().int().min(500).max(30_000).default(5_000),
        /** How often collected metrics and finished spans are sent. */
        intervalMs: z.number().int().min(5_000).max(3_600_000).default(60_000),
        /** Also send the audit records (OTLP logs) so a copy exists outside the PC (ADR 0012). */
        auditLogs: z.boolean().default(false),
      })
      .strict()
      .optional(),
  })
  .strict();

/** Folder (inside the workspace) where research mode keeps its documents. */
export const DEFAULT_RESEARCH_DIR = 'research';

/**
 * A research folder is a relative path below the workspace: not absolute, no
 * drive, no `..`, and not the workspace itself ("." would expose everything).
 */
export function isResearchDir(value: string): boolean {
  const v = value.trim();
  if (v === '' || v !== value) return false;
  if (/^[\\/]/.test(v) || /^[A-Za-z]:/.test(v) || v.includes(':')) return false;
  const parts = v.split(/[\\/]+/).filter((p) => p !== '');
  if (parts.length === 0) return false;
  if (parts.some((p) => p === '..' || p.trim() !== p)) return false;
  return parts.some((p) => p !== '.');
}

/** Largest text file pasted with Alt+V (KB); both the admin ceiling and the user choice. */
export const MAX_ATTACHMENT_KB = 1024;
export const DEFAULT_ATTACHMENT_KB = 200;

/** Files the user pastes with Alt+V: read by Blackbear itself, not by the model. */
export const attachmentsAdminSchema = z
  .object({
    /** Files outside the workspace (the user chose them; sensitive files stay refused). */
    outsideWorkspace: z.boolean().default(true),
    maxTextKB: z.number().int().min(1).max(MAX_ATTACHMENT_KB).default(MAX_ATTACHMENT_KB),
  })
  .strict();

const modelProfile = z
  .object({
    /** Most permissive mode this model may run in. */
    maxMode: z.enum(AGENT_MODES).default('auto'),
    /** Subset of `tools.allowed`; omitted = all tools the policy allows. */
    tools: z.array(z.string().min(1)).optional(),
    maxIterations: iterations.optional(),
  })
  .strict();

/**
 * What each tool category may do, per mode (ADR 0007). "allow" lets the mode
 * decide (auto-edit proceeds with writes, auto with everything), "ask" always
 * asks, "deny" refuses in every mode.
 */
const approvalRules = z
  .object({
    read: z.enum(APPROVAL_RULES).default('allow'),
    write: z.enum(APPROVAL_RULES).default('allow'),
    commit: z.enum(APPROVAL_RULES).default('allow'),
    execute: z.enum(APPROVAL_RULES).default('allow'),
    /** web_search, web_fetch (ADR 0009). */
    network: z.enum(APPROVAL_RULES).default('allow'),
  })
  .strict();

export const SEARCH_PROVIDERS = ['searxng', 'brave', 'google'] as const;

/**
 * One search service: SearXNG (own server, `url` required), the Brave Search
 * API or Google Programmable Search (both need an API key from an environment
 * variable; Google also the search engine id `cx`).
 */
const searchService = z
  .object({
    provider: z.enum(SEARCH_PROVIDERS).default('searxng'),
    /** SearXNG base URL (e.g. "http://127.0.0.1:18080"); the API address for the others. */
    url: z.string().min(1).max(500).optional(),
    /** SearXNG only: engines asked for (e.g. ["google"]); empty = the server's defaults. */
    engines: z.array(z.string().min(1).max(40)).default([]),
    apiKeyEnv: z.string().regex(ENV_NAME, '환경 변수 이름 형식이어야 합니다').optional(),
    /** Google Programmable Search engine id. */
    cx: z.string().min(1).max(100).optional(),
  })
  .strict();

/**
 * Web search and page fetching (ADR 0009). Without `search` the web tools are
 * not offered at all. `fallback` services are tried in order when the one
 * before fails (e.g. SearXNG is not reachable outside the company).
 */
export const webSchema = z
  .object({
    search: searchService
      .extend({ maxResults: z.number().int().min(1).max(20).default(8) })
      .optional(),
    fallback: z.array(searchService).max(3).default([]),
    fetch: z
      .object({
        /** Opening pages from search results and from the user's own messages. */
        enabled: z.boolean().default(true),
        /** Domains (with subdomains) never fetched. */
        deny: z.array(z.string().min(1).max(253)).default([]),
        maxBytes: z.number().int().min(10_000).max(10_000_000).default(2_000_000),
      })
      .strict()
      .default({}),
  })
  .strict();

/**
 * Admin policy v3 (ADR 0007). It contains only settings Blackbear enforces
 * today, so the file never promises a protection that does not exist. Older
 * versions are read through `parseAdminPolicy` (policy-file.ts).
 *
 * - `modelProfiles` is also the model allowlist: a model is usable only if it
 *   has its own profile or a `"*"` profile exists.
 * - `modes` holds everything about modes: which ones users may pick and the
 *   per-category approval rule that every mode is bounded by.
 */
export const AdminPolicySchema = z
  .object({
    schemaVersion: z.literal(3),
    network: z
      .object({ model: modelNetworkSchema.default({}), tools: toolNetworkSchema.default({}) })
      .strict()
      .default({}),
    modelProfiles: z.record(z.string().min(1), modelProfile).default({}),
    tools: z
      .object({
        allowed: z.array(z.string().min(1)).default([]),
        /**
         * The model may ask the person a question with choices (ask_user, ADR 0019).
         * On by default: it has no effect outside the conversation. false turns it off.
         */
        askUser: z.boolean().default(true),
      })
      .strict()
      .default({}),
    modes: z
      .object({
        /** Modes users may pick; Plan is always available. */
        allowed: z.array(z.enum(AGENT_MODES)).default([...AGENT_MODES]),
        approval: approvalRules.default({}),
      })
      .strict()
      .default({}),
    files: filesSchema.default({}),
    execution: executionSchema.default({}),
    web: webSchema.default({}),
    session: sessionSchema.default({}),
    logging: loggingAdminSchema.default({}),
    telemetry: telemetrySchema.default({}),
    attachments: attachmentsAdminSchema.default({}),
    /** Update checks and installs (ADR 0015); off by default. */
    updates: updatesAdminSchema.default({}),
    /** MCP servers whose tools the model may use (ADR 0035); none by default. */
    mcp: mcpAdminSchema.default({}),
    /**
     * Skills (ADR 0029): which skill folders are read. The company's (next to
     * the policy) and the user's by default; a project's (its .blackbear/skills)
     * only when listed, as they come with the repository. [] turns skills off.
     */
    skills: z
      .object({
        sources: z.array(z.enum(SKILL_SOURCES)).default(['admin', 'user']),
        /**
         * SHA-256 of the company skills.zip (ADR 0038), put here when the policy
         * is signed: PCs fetch that zip from the policy server when theirs differs.
         */
        zipSha256: z
          .string()
          .regex(/^[0-9a-f]{64}$/, 'SHA-256(16진수 소문자 64자)이어야 합니다')
          .optional(),
      })
      .strict()
      .default({}),
    /**
     * Starting values for users (ADR 0027). `provider` is the LLM server used
     * when the user's config names none, or one this policy does not allow.
     * It never widens anything: the server must be inside `network.model`.
     */
    defaults: z
      .object({
        provider: z
          .object({
            server: z.enum(LLM_SERVERS).default('openai-compatible'),
            baseUrl: z.string().min(1),
            model: z.string().min(1).optional(),
            toolCalling: z.boolean().optional(),
            contextTokens: z.number().int().min(512).optional(),
            apiKeyEnv: z.string().regex(ENV_NAME, '환경 변수 이름 형식이어야 합니다').optional(),
          })
          .strict()
          .optional(),
      })
      .strict()
      .default({}),
    agent: z
      .object({
        /**
         * Model calls per request before asking (or stopping). Unset = no
         * count: repeated actions and failures are caught instead (ADR 0020).
         */
        maxIterations: iterations.optional(),
        /**
         * When a turn reaches maxIterations in an interactive session, ask the
         * person whether to go on for another maxIterations calls. false = stop.
         */
        askToContinue: z.boolean().default(true),
        /**
         * The company's system prompt (ADR 0030): added after Blackbear's own
         * on every request, sub-agents and background tasks included. Guidance
         * for the model, not a control: what must not happen is the policy's.
         */
        systemPrompt: z.string().max(20_000).optional(),
        /**
         * Sub-agents (`delegate_tasks`, ADR 0024): read-only helpers the agent
         * runs side by side. Offered only when `tools.allowed` lists the tool.
         */
        subagents: z
          .object({
            /** How many run at the same time on the LLM server. */
            maxParallel: z.number().int().min(1).max(MAX_SUBAGENTS_PARALLEL).default(3),
            /** Tasks in one delegation. */
            maxTasks: z.number().int().min(1).max(MAX_SUBAGENT_TASKS).default(6),
            /** Model calls of one sub-agent; it stops (never asks) at the limit. */
            maxIterations: iterations.default(20),
            /** Model the sub-agents use (needs its own profile); omitted = the agent's model. */
            model: z.string().min(1).max(200).optional(),
          })
          .strict()
          .default({}),
        /**
         * Background tasks (`/task add`, ADR 0025): whole requests running in
         * their own conversations next to the one on screen. 0 = off.
         */
        tasks: z
          .object({ maxParallel: z.number().int().min(0).max(MAX_TASKS_PARALLEL).default(2) })
          .strict()
          .default({}),
      })
      .strict()
      .default({}),
  })
  .strict();

/** The admin policy used by the resolver (always the current version). */
export type AdminPolicy = z.infer<typeof AdminPolicySchema>;
export type ModelProfileInput = z.input<typeof modelProfile>;

/** Current admin policy schema version. */
export const ADMIN_SCHEMA_VERSION = 3;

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
const EFFORT_LEVEL_VALUES = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
/** A reasoning effort: a level name or a number 1-100 (see providers/efforts.ts). */
const effortValue = z.union([z.enum(EFFORT_LEVEL_VALUES), z.number().int().min(1).max(100)]);
const effortSpecSchema = z
  .object({
    levels: z.array(z.enum(EFFORT_LEVEL_VALUES)).max(EFFORT_LEVEL_VALUES.length),
    numbers: z.boolean().default(false),
  })
  .strict();
export type EffortSpecConfig = z.infer<typeof effortSpecSchema>;

const connectionSchema = z
  .object({
    server: z.enum(LLM_SERVERS).default('openai-compatible'),
    baseUrl: z.string().min(1),
    model: z.string().min(1).optional(),
    apiKeyEnv: z.string().regex(ENV_NAME, '환경 변수 이름 형식이어야 합니다').optional(),
    toolCalling: z.boolean().default(false),
    contextTokens: z.number().int().min(512).optional(),
    /**
     * Reasoning effort levels per model id ("*" = every model of this server),
     * overriding the built-in presets (`/effort edit` writes these).
     */
    efforts: z.record(z.string().min(1).max(200), effortSpecSchema).optional(),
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
        reasoningEffort: effortValue.optional(),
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
          /**
           * Lowers the admin limit for this user only. Unset = the admin limit;
           * a default here would cap every admin limit above it.
           */
          maxIterations: iterations.optional(),
          turnTimeoutMs: z
            .number()
            .int()
            .min(1_000)
            .max(3_600_000)
            .default(DEFAULT_TURN_TIMEOUT_MS),
          maxContextChars: z.number().int().min(1_000).default(120_000),
          /**
           * No longer used (ADR 0030): the system prompt is Blackbear's plus the
           * company's. Still accepted so older config files load; noted as ignored.
           */
          systemPrompt: z.string().max(20_000).optional(),
          /** Fewer sub-agents at a time than the admin allows (never more). */
          subagents: z
            .object({ maxParallel: z.number().int().min(1).max(MAX_SUBAGENTS_PARALLEL).optional() })
            .strict()
            .default({}),
          /** Fewer background tasks at a time than the admin allows (0 = none). */
          tasks: z
            .object({ maxParallel: z.number().int().min(0).max(MAX_TASKS_PARALLEL).optional() })
            .strict()
            .default({}),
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
        /** Show answers formatted as Markdown (headings, lists, tables, code); /markdown switches it. */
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
        /** Older log files are deleted at start (capped by the admin `logging.maxRetentionDays`). */
        retentionDays: z
          .number()
          .int()
          .min(1)
          .max(HARD_MAX_RETENTION_DAYS)
          .default(DEFAULT_LOG_RETENTION_DAYS),
        /** A day goes on in a new file once its file reaches this size. */
        maxFileMB: z.number().int().min(1).max(1_000).default(DEFAULT_LOG_FILE_MB),
      })
      .strict()
      .default({}),
    /** Alt+V text files: the size limit, capped by the admin `attachments.maxTextKB`. */
    attachments: z
      .object({
        maxTextKB: z.number().int().min(1).max(MAX_ATTACHMENT_KB).default(DEFAULT_ATTACHMENT_KB),
      })
      .strict()
      .default({}),
    /** Sending to the collector the admin configured; a user may only turn it off. */
    telemetry: z
      .object({ export: z.boolean().default(true) })
      .strict()
      .default({}),
    /** MCP servers of the admin policy to leave out (ADR 0035). */
    mcp: mcpUserSchema.default({}),
    /** Fewer skill folders than the admin allows, and skills to leave out (ADR 0029). */
    skills: z
      .object({
        sources: z.array(z.enum(SKILL_SOURCES)).optional(),
        disabled: z.array(z.string().min(1).max(64)).default([]),
      })
      .strict()
      .default({}),
    /**
     * The new-version notice when the admin turned update checks on; a user may
     * only turn it off, or lower automatic installs to notices (ADR 0032).
     */
    updates: z
      .object({
        notify: z.boolean().default(true),
        mode: z.enum(['auto', 'notify']).optional(),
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
            network: z.enum(APPROVAL_RULES).optional(),
          })
          .strict()
          .default({}),
      })
      .strict()
      .default({}),
    /** Research mode (ADR 0021 §8): the only folder its file tools see. */
    research: z
      .object({
        outputDir: z
          .string()
          .max(200)
          .refine(isResearchDir, '작업 폴더 안의 하위 폴더(상대 경로, .. 없이)여야 합니다')
          .default(DEFAULT_RESEARCH_DIR),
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
        /** "deny" turns the admin's "ask" for unlisted hosts back into refusals; "ask" cannot widen. */
        unlisted: z.enum(['deny', 'ask']).optional(),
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
