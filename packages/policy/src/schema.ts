// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { z } from 'zod';
import { LOG_LEVELS } from '@blackbear/telemetry';

/** Hard ceiling on agent iterations; no configuration can exceed it. */
export const HARD_MAX_ITERATIONS = 50;
export const DEFAULT_MAX_ITERATIONS = 8;

const endpointRule = z
  .object({
    url: z.string().min(1),
    description: z.string().max(200).optional(),
  })
  .strict();

/**
 * Administrator policy (`policy.json`). It is the ceiling: user configuration
 * can only narrow what it allows. Unknown keys are rejected so a typo never
 * silently turns into "allowed".
 *
 * `execution` only accepts "disabled" in Phase 1: unrestricted shell execution
 * and untrusted tools stay off until OS-level enforcement exists.
 */
export const AdminPolicySchema = z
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
      .object({
        maxIterations: z
          .number()
          .int()
          .min(1)
          .max(HARD_MAX_ITERATIONS)
          .default(DEFAULT_MAX_ITERATIONS),
      })
      .strict()
      .default({}),
  })
  .strict();

export type AdminPolicy = z.infer<typeof AdminPolicySchema>;

const ENV_NAME = /^[A-Z_][A-Z0-9_]*$/;

/** User configuration (`~/.blackbear/config.json`). */
export const UserConfigSchema = z
  .object({
    provider: z
      .object({
        type: z.enum(['openai-compatible', 'mock']).default('openai-compatible'),
        baseUrl: z.string().min(1).optional(),
        model: z.string().min(1).optional(),
        timeoutMs: z.number().int().min(1_000).max(600_000).default(60_000),
        stream: z.boolean().default(true),
        toolCalling: z.boolean().default(false),
        // Name of the environment variable holding the API key; never the key itself.
        apiKeyEnv: z.string().regex(ENV_NAME, '환경 변수 이름 형식이어야 합니다').optional(),
        temperature: z.number().min(0).max(2).optional(),
        maxTokens: z.number().int().min(1).optional(),
      })
      .strict()
      .default({}),
    agent: z
      .object({
        maxIterations: z
          .number()
          .int()
          .min(1)
          .max(HARD_MAX_ITERATIONS)
          .default(DEFAULT_MAX_ITERATIONS),
        turnTimeoutMs: z.number().int().min(1_000).max(3_600_000).default(300_000),
        maxContextChars: z.number().int().min(1_000).default(120_000),
        systemPrompt: z.string().max(20_000).optional(),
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
