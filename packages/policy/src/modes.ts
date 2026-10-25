// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

/**
 * Agent modes, ordered from least to most capable. The former Debug mode was
 * folded into Code, which runs commands too (ADR 0006 D).
 */
export const AGENT_MODES = ['ask', 'plan', 'architect', 'code'] as const;
export type AgentMode = (typeof AGENT_MODES)[number];

/** What kind of effect a tool has; modes and approvals are defined in these terms. */
/** `commit` is kept apart from `write`: a commit enters shared history (ADR 0005 §6). */
export type ToolCategory = 'read' | 'write' | 'commit' | 'execute' | 'network';

/** Upper bound of tool categories per mode (docs/ARCHITECTURE.md §4.1). */
export const MODE_TOOL_CATEGORIES: Record<AgentMode, readonly ToolCategory[]> = {
  ask: ['read'],
  plan: ['read'],
  architect: ['read', 'write', 'commit'],
  code: ['read', 'write', 'commit', 'execute'],
};

/**
 * Modes whose safeguards exist in the current build. A mode is only offered
 * once the approval engine and tools it relies on are implemented (ROADMAP).
 */
export const IMPLEMENTED_MODES: readonly AgentMode[] = AGENT_MODES;

export const MODE_LABEL: Record<AgentMode, string> = {
  ask: 'Ask (질의응답, 읽기 전용)',
  plan: 'Plan (계획 수립, 읽기 전용)',
  architect: 'Architect (설계·구조, 파일 쓰기)',
  code: 'Code (코드 수정, 파일 쓰기·명령 실행)',
};

export const MODE_AVAILABLE_FROM: Record<AgentMode, string> = {
  ask: 'Phase 2',
  plan: 'Phase 4',
  architect: 'Phase 4',
  code: 'Phase 4',
};

export function modeRank(mode: AgentMode): number {
  return AGENT_MODES.indexOf(mode);
}

export function isAgentMode(value: string): value is AgentMode {
  return (AGENT_MODES as readonly string[]).includes(value);
}

/** Older files may say "debug"; it became part of "code". */
export function legacyMode(value: unknown): unknown {
  return value === 'debug' ? 'code' : value;
}
