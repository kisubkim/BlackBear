// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

// Types for skills-zip.mjs (used by its tests and the console).
export interface SkillEntry {
  path: string;
  data: Buffer;
}
export const SKILLS_ZIP: string;
export function skillHeader(
  text: string,
): { name: string; description: string; body: string } | { error: string };
export function checkSkills(entries: SkillEntry[]): { name: string; description: string }[];
export function folderEntries(dir: string): SkillEntry[];
export function packSkills(entries: SkillEntry[]): Buffer;
export function readSkillsZip(buf: Buffer): SkillEntry[];
