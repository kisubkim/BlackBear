// Copyright (c) 2026 Kisub Kim
// SPDX-License-Identifier: MIT

// Types for mirror.mjs (used by its tests and the install tests).
export function mirrorUrl(text: string): string;
export function pointAtMirror(source: string, placeholder: string, line: string): string;
export function mergeSums(existing: string, added: string): string;
export function buildMirror(
  urlArg: string,
  folderArg?: string,
  policyUrl?: string,
): { url: string; folder: string; version: string };
