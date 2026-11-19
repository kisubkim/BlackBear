// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import type { BlackbearProgram } from './prepare-policy.mjs';

// Types for make-mirror.mjs (used by its tests and tools/build/mirror.mjs).
export function mirrorUrl(text: string): string;
export function pointAtMirror(source: string, placeholder: string, line: string): string;
export function mergeSums(existing: string, added: string): string;
export function newestVersion(release: string): string;
export function installerTemplates(): { ps1: string; sh: string };
export function fillMirror(options: {
  release: string;
  version: string;
  url: string;
  policyUrl?: string;
  folder: string;
  templates?: { ps1: string; sh: string };
}): { url: string; policyUrl: string; folder: string; version: string; files: string[] };
export function autoSign(
  folder: string,
  options?: { state?: string; bb?: BlackbearProgram; now?: Date },
): string;
