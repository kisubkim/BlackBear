// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { readFileSync } from 'node:fs';
import { ErrorCode } from '@blackbear/shared';
import type { BlackbearError } from '@blackbear/shared';

export interface Io {
  stdout: { write(text: string): unknown; isTTY?: boolean };
  stderr: { write(text: string): unknown };
  stdinIsTty: boolean;
  env: Readonly<Record<string, string | undefined>>;
  cwd: string;
}

export function processIo(): Io {
  return {
    stdout: process.stdout,
    stderr: process.stderr,
    stdinIsTty: process.stdin.isTTY === true,
    env: process.env,
    cwd: process.cwd(),
  };
}

export const ExitCode = {
  Ok: 0,
  Failure: 1,
  Usage: 2,
  Denied: 3,
  Cancelled: 130,
} as const;

export function exitCodeFor(error: BlackbearError): number {
  if (error.code === ErrorCode.CliUsage || error.code === ErrorCode.CliNotTty)
    return ExitCode.Usage;
  if (error.code === ErrorCode.AgentCancelled || error.code === ErrorCode.ProviderCancelled) {
    return ExitCode.Cancelled;
  }
  if (error.code.startsWith('BB_POLICY_') || error.code.startsWith('BB_CONFIG_'))
    return ExitCode.Denied;
  return ExitCode.Failure;
}

let cachedVersion: string | undefined;

/** Set by the release bundler (tools/build), where package.json is not next to the code. */
declare const __BLACKBEAR_VERSION__: string | undefined;

export function cliVersion(): string {
  if (cachedVersion === undefined) {
    if (typeof __BLACKBEAR_VERSION__ === 'string') {
      cachedVersion = __BLACKBEAR_VERSION__;
    } else {
      const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
        version?: string;
      };
      cachedVersion = pkg.version ?? '0.0.0';
    }
  }
  return cachedVersion;
}
