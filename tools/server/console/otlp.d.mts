// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

// Types for otlp.mjs (used by its tests).

export const OTLP_PATHS: string[];
export function deriveRecords(kind: string, body: unknown): Record<string, unknown>[];
export function tokenMatches(header: string | undefined, token: string | undefined): boolean;

export interface UsageSummary {
  days: number;
  from: string;
  to: string;
  totals: {
    turns: number;
    errors: number;
    tin: number;
    tout: number;
    medianMs: number | null;
    p95Ms: number | null;
  };
  perDay: { day: string; turns: number; errors: number; tin: number; tout: number }[];
  models: { model: string; turns: number; tin: number; tout: number; avgMs: number }[];
  modes: { mode: string; n: number }[];
  statuses: { status: string; n: number }[];
  errorCodes: { code: string; n: number }[];
  tools: { name: string; calls: number; failed: number; denied: number; avgMs: number }[];
  versions: { version: string; n: number }[];
  audit: { event: string; n: number }[];
}

export class OtlpStore {
  constructor(dir: string, options?: { retentionDays?: number; now?: () => number });
  ingest(kind: string, body: unknown): number;
  prune(): void;
  summary(days?: number): UsageSummary;
}
