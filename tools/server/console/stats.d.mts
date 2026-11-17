// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

// Types for stats.mjs (used by its tests).
export interface LogEntry {
  time: Date;
  ip: string;
  method: string;
  path: string;
  status: number;
}
export interface Stats {
  days: number;
  since: string;
  firstRecord: string | null;
  downloads: Record<string, number>;
  installs: Record<'get.ps1' | 'get.sh', number>;
  updateChecks: number;
  policy: { fetches: number; clients24h: number; clients7d: number };
  daily: { date: string; downloads: number; installs: number; policy: number }[];
}
export function parseLine(line: string, state?: { fields?: string[] }): LogEntry | null;
export function readTail(file: string, maxBytes?: number): string[];
export function classify(path: string): { kind: string; name: string } | null;
export function computeStats(entries: LogEntry[], options?: { now?: Date; days?: number }): Stats;
export function logFiles(paths: string[], newest?: number): string[];
export function statsFromLogs(
  files: string[],
  options?: { now?: Date; days?: number },
): (Stats & { logs: number; missingLogs: number }) | null;
