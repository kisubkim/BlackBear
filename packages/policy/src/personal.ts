// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parseAdminPolicy } from './policy-file.js';
import { SIGNING_FILE } from './signing.js';

/**
 * Personal mode (ADR 0033): on a PC without any company policy, the person
 * may turn on a policy of their own, kept in their Blackbear folder. It takes
 * the admin policy's place and the person answers for what it allows.
 *
 * It is never used where a company policy exists or is being set up: the
 * system policy folder holding a policy, the policy's public keys or the
 * block file turns it off.
 */

export const PERSONAL_POLICY_FILE = 'personal-policy.json';
/** A company puts this file in the system policy folder to forbid personal mode. */
export const PERSONAL_BLOCK_FILE = 'no-personal-mode';

/** Why personal mode cannot be used on this PC, or null when it can. */
export function personalModeBlocked(systemPolicyPath: string): string | null {
  const dir = dirname(systemPolicyPath);
  if (existsSync(systemPolicyPath)) return '회사 정책이 있습니다';
  if (existsSync(join(dir, SIGNING_FILE))) return `회사 정책의 공개 키(${SIGNING_FILE})가 있습니다`;
  if (existsSync(join(dir, PERSONAL_BLOCK_FILE))) {
    return `회사가 개인 모드를 막았습니다(${join(dir, PERSONAL_BLOCK_FILE)})`;
  }
  return null;
}

/** Tools a new personal policy allows: reading, editing and git, no commands. */
export const PERSONAL_DEFAULT_TOOLS = [
  'current_time',
  'read_file',
  'list_dir',
  'glob_files',
  'search_text',
  'git_status',
  'git_diff',
  'git_log',
  'edit_file',
  'create_file',
  'git_commit',
] as const;

/**
 * The policy a person starts personal mode with: safe like a company default
 * (no shell, commits asked, no cloud by default) but with no server yet; the
 * servers the person adds with /server add join `network.model.allow`.
 */
export function personalPolicyTemplate(): Record<string, unknown> {
  return {
    schemaVersion: 3,
    network: {
      model: { allow: [], deny: [], requireTls: false },
      tools: { mode: 'deny-all', allow: [], hostPorts: [] },
    },
    modelProfiles: { '*': { maxMode: 'auto-edit' } },
    tools: { allowed: [...PERSONAL_DEFAULT_TOOLS] },
    modes: {
      allowed: ['plan', 'manual', 'auto-edit'],
      approval: { read: 'allow', write: 'allow', commit: 'ask', execute: 'ask' },
    },
    execution: { shell: 'disabled' },
    session: { persistence: true, maxRetentionDays: 30 },
  };
}

function readPolicy(path: string): Record<string, unknown> {
  const text = readFileSync(path, 'utf8').replace(/^\s+/, '');
  return JSON.parse(text) as Record<string, unknown>;
}

/** Writes a personal policy, never one Blackbear would then refuse (default deny). */
function writePolicy(path: string, policy: Record<string, unknown>): void {
  const parsed = parseAdminPolicy(policy);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    throw new Error(
      `개인 정책이 올바르지 않게 됩니다: ${first?.path.join('.') ?? ''} ${first?.message ?? ''}`,
    );
  }
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(policy, null, 2)}\n`, { mode: 0o600 });
}

/** Turns personal mode on with the starting policy; an existing one is kept. */
export function createPersonalPolicy(path: string): 'created' | 'exists' {
  if (existsSync(path)) return 'exists';
  writePolicy(path, personalPolicyTemplate());
  return 'created';
}

/** Turns personal mode off; the policy is kept next to it for a later `on`. */
export function disablePersonalPolicy(path: string): string | null {
  if (!existsSync(path)) return null;
  const kept = `${path}.off`;
  renameSync(path, kept);
  return kept;
}

/** Turns personal mode back on with the policy kept by `off`, if any. */
export function restorePersonalPolicy(path: string): boolean {
  const kept = `${path}.off`;
  if (existsSync(path) || !existsSync(kept)) return false;
  renameSync(kept, path);
  return true;
}

type Json = Record<string, unknown>;
const section = (parent: Json, key: string): Json => {
  const value = parent[key];
  const out = typeof value === 'object' && value !== null && !Array.isArray(value) ? value : {};
  parent[key] = out;
  return out as Json;
};

/** Adds an LLM server to the personal policy's allow list (from /server add). */
export function addPersonalEndpoint(path: string, url: string): void {
  const policy = readPolicy(path);
  const model = section(section(policy, 'network'), 'model');
  const allow = Array.isArray(model['allow']) ? (model['allow'] as unknown[]) : [];
  const known = allow.some(
    (e) =>
      e === url || (typeof e === 'object' && e !== null && (e as { url?: unknown }).url === url),
  );
  if (!known) allow.push({ url, description: '/server add (개인 모드)' });
  model['allow'] = allow;
  writePolicy(path, policy);
}

/** Sets the personal policy's update checks (ADR 0032): mirror, how, or off. */
export function setPersonalUpdates(
  path: string,
  updates: { mode: 'off' | 'notify' | 'auto'; source?: string | undefined },
): void {
  const policy = readPolicy(path);
  const current = section(policy, 'updates');
  current['mode'] = updates.mode;
  if (updates.source !== undefined) current['source'] = updates.source;
  // Automatic installs need the mirror's public keys (set by hand in the file).
  const keys = Array.isArray(current['keys']) ? current['keys'] : [];
  if (updates.mode === 'auto' && keys.length === 0) {
    throw new Error(
      '자동 설치에는 미러의 공개 키(updates.keys)가 필요합니다. 개인 정책 파일에 넣으세요',
    );
  }
  writePolicy(path, policy);
}
