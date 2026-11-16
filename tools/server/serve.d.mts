// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

// Types for serve.mjs (used by its tests).
import type { Server } from 'node:http';
import type { Stats } from 'node:fs';

export interface ServeOptions {
  root: string;
  port: number;
  host: string;
  prefix: string;
  cert?: string;
  key?: string;
  pfx?: string;
  passphraseEnv?: string;
  log?: string;
}
export const CONTENT_TYPES: Record<string, string>;
export function parseArgs(argv: string[]): ServeOptions;
export function resolveRequest(
  root: string,
  prefix: string,
  urlPath: string,
): { path: string; name: string; stat: Stats } | null;
export function handler(options: ServeOptions): (req: unknown, res: unknown) => void;
export function start(options: ServeOptions): Promise<Server>;
