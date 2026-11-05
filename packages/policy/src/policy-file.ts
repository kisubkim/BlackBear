// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { z } from 'zod';
import { APPROVAL_RULES } from './approval.js';
import { AGENT_MODES, modeRank } from './modes.js';
import type { AgentMode } from './modes.js';
import {
  AdminPolicySchema,
  endpointRule,
  executionSchema,
  filesSchema,
  iterations,
  modelNetworkSchema,
  sessionSchema,
  toolNetworkSchema,
} from './schema.js';
import type { AdminPolicy, ModelProfileInput } from './schema.js';

/**
 * Admin policy files of every version. Older versions are still accepted and
 * converted to the current one (schema.ts); a conversion never allows more
 * than the older file did under its own rules. All compatibility handling for
 * admin files lives here, so the current schema stays free of old names.
 */

/** Admin policy v1 (Phase 1). */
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
    agent: z.object({ maxIterations: iterations.optional() }).strict().default({}),
  })
  .strict();

export type AdminPolicyV1 = z.infer<typeof AdminPolicyV1Schema>;

/** v2 role modes; Debug from even older files meant Code. */
const V2_MODES = ['ask', 'plan', 'architect', 'code'] as const;
const V2_APPROVAL_MODES = ['manual', 'auto-edit', 'auto'] as const;

const v2ModelProfile = z
  .object({
    maxMode: z.preprocess((v) => (v === 'debug' ? 'code' : v), z.enum(V2_MODES).default('ask')),
    tools: z.array(z.string().min(1)).optional(),
    maxIterations: iterations.optional(),
    maxApprovalMode: z.enum(V2_APPROVAL_MODES).optional(),
  })
  .strict();

/**
 * Admin policy v2 (Phases 2-5): role modes and approval modes were separate
 * (ADR 0005 §8), and mode settings were spread over `modelProfiles` and `tools`.
 */
export const AdminPolicyV2Schema = z
  .object({
    schemaVersion: z.literal(2),
    network: z
      .object({ model: modelNetworkSchema.default({}), tools: toolNetworkSchema.default({}) })
      .strict()
      .default({}),
    modelProfiles: z.record(z.string().min(1), v2ModelProfile).default({}),
    tools: z
      .object({
        allowed: z.array(z.string().min(1)).default([]),
        shell: z.literal('disabled').default('disabled'),
        untrusted: z.literal('disabled').default('disabled'),
        approval: z
          .object({
            read: z.enum(APPROVAL_RULES).default('allow'),
            write: z.enum(APPROVAL_RULES).default('ask'),
            commit: z.enum(APPROVAL_RULES).default('ask'),
            execute: z.enum(APPROVAL_RULES).default('ask'),
          })
          .strict()
          .default({}),
        approvalModes: z.array(z.enum(V2_APPROVAL_MODES)).default(['manual']),
      })
      .strict()
      .default({}),
    files: filesSchema.default({}),
    execution: executionSchema.default({}),
    session: sessionSchema.default({}),
    agent: z.object({ maxIterations: iterations.optional() }).strict().default({}),
  })
  .strict();

export type AdminPolicyV2 = z.infer<typeof AdminPolicyV2Schema>;

/**
 * v1 → v2. Every model gets the most restrictive mode (Ask), and writes,
 * commits and commands are refused: v1 knew only reading.
 */
export function convertV1(v1: AdminPolicyV1): AdminPolicyV2 {
  const profiles: Record<string, z.input<typeof v2ModelProfile>> = {};
  for (const id of v1.models.allowed ?? ['*']) profiles[id] = { maxMode: 'ask' };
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
    tools: {
      allowed: v1.tools.allowed,
      approval: { write: 'deny', commit: 'deny', execute: 'deny' },
    },
    agent: v1.agent.maxIterations === undefined ? {} : { maxIterations: v1.agent.maxIterations },
  });
}

/**
 * v2 role → mode ceiling. The read-only roles become Plan; Architect, which
 * wrote any file, also becomes Plan (documents only), a narrowing. Code keeps
 * everything and is bounded by the approval-mode ceiling below.
 */
const V2_MODE_CEILING: Record<(typeof V2_MODES)[number], AgentMode> = {
  ask: 'plan',
  plan: 'plan',
  architect: 'plan',
  code: 'auto',
};

function stricter(a: AgentMode, b: AgentMode): AgentMode {
  return modeRank(a) <= modeRank(b) ? a : b;
}

/**
 * v2 → v3 (ADR 0007). The meaning of the v2 file is kept: its defaults (writes,
 * commits and commands ask; only the manual approval mode) carry over, so a
 * v2 file grants exactly what it did before the modes were merged.
 */
export function convertV2(v2: AdminPolicyV2): AdminPolicy {
  const profiles: Record<string, ModelProfileInput> = {};
  for (const [id, p] of Object.entries(v2.modelProfiles)) {
    profiles[id] = {
      maxMode: stricter(V2_MODE_CEILING[p.maxMode], p.maxApprovalMode ?? 'auto'),
      ...(p.tools ? { tools: p.tools } : {}),
      ...(p.maxIterations === undefined ? {} : { maxIterations: p.maxIterations }),
    };
  }
  const allowed = new Set<AgentMode>(['plan', 'manual', ...v2.tools.approvalModes]);
  return AdminPolicySchema.parse({
    schemaVersion: 3,
    network: v2.network,
    modelProfiles: profiles,
    tools: { allowed: v2.tools.allowed },
    modes: {
      allowed: AGENT_MODES.filter((m) => allowed.has(m)),
      approval: v2.tools.approval,
    },
    files: v2.files,
    execution: v2.execution,
    session: v2.session,
    agent: {
      ...(v2.agent.maxIterations === undefined ? {} : { maxIterations: v2.agent.maxIterations }),
      askToContinue: true,
    },
  });
}

export type AdminPolicyParse =
  | { success: true; data: AdminPolicy; sourceVersion: 1 | 2 | 3 }
  | { success: false; error: z.ZodError };

/** Parses any schema version and returns the current one. */
export function parseAdminPolicy(raw: unknown): AdminPolicyParse {
  const version = (raw as { schemaVersion?: unknown } | null)?.schemaVersion;
  if (version === 1) {
    const parsed = AdminPolicyV1Schema.safeParse(raw);
    return parsed.success
      ? { success: true, data: convertV2(convertV1(parsed.data)), sourceVersion: 1 }
      : { success: false, error: parsed.error };
  }
  if (version === 2) {
    const parsed = AdminPolicyV2Schema.safeParse(raw);
    return parsed.success
      ? { success: true, data: convertV2(parsed.data), sourceVersion: 2 }
      : { success: false, error: parsed.error };
  }
  const parsed = AdminPolicySchema.safeParse(raw);
  return parsed.success
    ? { success: true, data: parsed.data, sourceVersion: 3 }
    : { success: false, error: parsed.error };
}
