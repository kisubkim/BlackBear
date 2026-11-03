// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

/** Process surroundings the engine reads; injected so tests never touch the real ones. */
export interface Io {
  stdout: { write(text: string): unknown; isTTY?: boolean };
  stderr: { write(text: string): unknown };
  stdinIsTty: boolean;
  env: Readonly<Record<string, string | undefined>>;
  cwd: string;
}
