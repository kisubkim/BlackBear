// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

// Types for console.mjs (used by its tests).
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { Sessions } from './auth.mjs';

export interface ConsoleOptions {
  root: string;
  data: string;
  publicUrl?: string;
  logs?: string[];
  port?: number;
  host?: string;
  cert?: string;
  key?: string;
  pfx?: string;
  passphraseEnv?: string;
  /** Path of blackbear.mjs, or false to run without checks. */
  blackbear?: string | false;
  allowHttpLogin?: boolean;
  secure?: boolean;
  sessions?: Sessions;
  /** false: no OTLP collector (ADR 0036). */
  otlp?: boolean;
  /** Environment variable holding the token the PCs must send (Bearer). */
  otlpTokenEnv?: string;
  /** Test hook: the token itself. */
  otlpToken?: string;
  otlpDays?: number;
}
export function mirrorInfo(root: string): Record<string, unknown>;
export function policyInfo(root: string, now?: Date): Record<string, unknown>;
export function policySummary(policy: Record<string, unknown>): Record<string, unknown>;
export function templates(): {
  policies: { name: string; label: string; json: unknown }[];
  configs: { name: string; label: string; json: unknown }[];
};
export function runCheck(
  bb: { node: string; mjs: string } | null,
  kind: 'policy' | 'config',
  value: unknown,
): { ok: boolean | null; output: string };
export function createConsole(
  options: ConsoleOptions,
): (req: IncomingMessage, res: ServerResponse) => Promise<void>;
export function parseArgs(argv: string[]): ConsoleOptions & { logs: string[] };
export function start(options: ConsoleOptions): Promise<Server>;
export function readSkills(root: string): { path: string; data: Buffer }[];
export function writeSkills(root: string, entries: { path: string; data: Buffer }[]): void;
export function skillsOf(
  entries: { path: string; data: Buffer }[],
): { name: string; description: string; body: string; files: string[] }[];
export function builtinPrompt(bb: { node: string; mjs: string } | null): string | null;
