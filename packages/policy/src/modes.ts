// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

/**
 * Modes, ordered from least to most permissive (ADR 0007). One mode decides
 * both what may be done at all and what proceeds without a question; it
 * replaced the former agent modes (Ask, Plan, Architect, Code) and approval
 * modes (manual, auto-edit, auto).
 *
 * - research: web research written up as documents in the research folder;
 *   nothing else of the workspace is visible (ADR 0021 §8)
 * - plan: read, and write documents only (no code, commits or commands)
 * - manual: everything, asking before each change or command
 * - auto-edit: file changes proceed on their own, commits and commands ask
 * - auto: everything proceeds on its own where the admin rule allows it
 *
 * Research sits below Plan because it can touch the least of the PC; it is
 * not part of the Shift+Tab cycle, and moving into or out of it starts a new
 * conversation (see `crossesResearch`).
 *
 * Final behaviour = the strictest of: built-in locks, the admin category rule
 * (`tools.approval`), the admin's `agent.modes`, the model profile's
 * `maxMode`, and the user's choice.
 */
export const AGENT_MODES = ['research', 'plan', 'manual', 'auto-edit', 'auto'] as const;
export type AgentMode = (typeof AGENT_MODES)[number];

/** What kind of effect a tool has; modes and approvals are defined in these terms. */
/** `commit` is kept apart from `write`: a commit enters shared history (ADR 0005 §6). */
export type ToolCategory = 'read' | 'write' | 'commit' | 'execute' | 'network';

/**
 * Research mode keeps the PC's own data out of the conversation, so web search
 * cannot carry it out (ADR 0021 §8). Only tools whose every capability is
 * listed here are offered; file tools then work inside the research folder.
 */
export const RESEARCH_CAPABILITIES: readonly string[] = [
  'fs.read',
  'fs.write',
  'web.access',
  'user.ask',
  'time.read',
  // Sub-agents of a research turn run in research mode themselves (ADR 0024).
  'agent.delegate',
];

export function isResearch(mode: AgentMode): boolean {
  return mode === 'research';
}

/**
 * True when a change of mode moves between research and the workspace modes.
 * The conversation must not cross: workspace content could leave through web
 * search, and web content (possibly injected instructions) must not reach
 * tools that change the workspace.
 */
export function crossesResearch(from: AgentMode, to: AgentMode): boolean {
  return isResearch(from) !== isResearch(to);
}

/** Upper bound of tool categories per mode; Plan writes documents only (see isDocumentPath). */
export const MODE_TOOL_CATEGORIES: Record<AgentMode, readonly ToolCategory[]> = {
  research: ['read', 'write', 'network'],
  plan: ['read', 'write', 'network'],
  manual: ['read', 'write', 'commit', 'execute', 'network'],
  'auto-edit': ['read', 'write', 'commit', 'execute', 'network'],
  auto: ['read', 'write', 'commit', 'execute', 'network'],
};

/**
 * Categories that may run without a question in each mode, provided the
 * admin rule for the category is "allow". Web search (`network`) is turned on
 * by the user per session (`/search on`, ADR 0009), which is the consent; an
 * admin "ask" still makes every search ask. Choosing research mode is the
 * consent there, and its writes stay inside the research folder.
 */
const AUTO_CATEGORIES: Record<AgentMode, readonly ToolCategory[]> = {
  research: ['read', 'write', 'network'],
  plan: ['read', 'network'],
  manual: ['read', 'network'],
  'auto-edit': ['read', 'write', 'network'],
  auto: ['read', 'write', 'commit', 'execute', 'network'],
};

export const MODE_LABEL: Record<AgentMode, string> = {
  research: '자료 조사',
  plan: 'Plan',
  manual: '수동',
  'auto-edit': '편집 자동',
  auto: '자동',
};

export const MODE_DESCRIPTION: Record<AgentMode, string> = {
  research: '웹에서 자료를 찾아 조사 폴더에 문서로 정리(작업 폴더의 다른 파일은 보지 않음)',
  plan: '계획 수립 - 읽기와 문서 작성만(코드 수정·커밋·명령 실행 없음)',
  manual: '파일 변경·커밋·명령 실행마다 승인',
  'auto-edit': '파일 변경은 자동 적용, 커밋·명령 실행은 승인',
  auto: '파일 변경·커밋·명령 실행 모두 자동(관리자가 허용한 범위)',
};

export function modeRank(mode: AgentMode): number {
  return AGENT_MODES.indexOf(mode);
}

export function isAgentMode(value: string): value is AgentMode {
  return (AGENT_MODES as readonly string[]).includes(value);
}

/** True when `mode` lets calls of `category` proceed without asking (if the admin allows it). */
export function proceedsAutomatically(mode: AgentMode, category: ToolCategory): boolean {
  return AUTO_CATEGORIES[mode].includes(category);
}

/**
 * Modes the user can pick: listed by the admin and within the model's
 * ceiling. Plan is always available, since it can do the least.
 */
export function selectableModes(adminModes: readonly AgentMode[], maxMode: AgentMode): AgentMode[] {
  return AGENT_MODES.filter(
    (m) => m === 'plan' || (adminModes.includes(m) && modeRank(m) <= modeRank(maxMode)),
  );
}

/** The requested mode if selectable, otherwise the most permissive selectable one below it. */
export function effectiveMode(
  requested: AgentMode,
  adminModes: readonly AgentMode[],
  maxMode: AgentMode,
): AgentMode {
  const allowed = selectableModes(adminModes, maxMode).filter(
    (m) => modeRank(m) <= modeRank(requested),
  );
  return allowed.at(-1) ?? 'plan';
}

/** Mode names of earlier versions (ADR 0005, 0006). */
const LEGACY_READ_ONLY = ['ask', 'plan', 'architect'];
const LEGACY_WORKING = ['code', 'debug'];

/**
 * User configuration files only (admin files are converted in policy-file.ts).
 * Maps an earlier agent mode (and approval mode, when known) to a mode:
 * the read-only roles become Plan, Code/Debug take the approval mode. Other
 * values pass through for the schema to judge.
 */
export function legacyMode(value: unknown, approval?: unknown): unknown {
  if (typeof value !== 'string') return value;
  if (LEGACY_READ_ONLY.includes(value)) return 'plan';
  if (LEGACY_WORKING.includes(value)) {
    return typeof approval === 'string' && isAgentMode(approval) ? approval : 'auto';
  }
  return value;
}

/** Extensions of files Plan may write: prose, not code. */
export const DOCUMENT_EXTENSIONS: readonly string[] = [
  '.md',
  '.markdown',
  '.txt',
  '.rst',
  '.adoc',
  '.asciidoc',
  '.org',
];

/** True for a document Plan may write (by extension; code blocks inside documents are fine). */
export function isDocumentPath(path: string): boolean {
  const name = path.split(/[\\/]/).pop()?.toLowerCase() ?? '';
  const dot = name.lastIndexOf('.');
  return dot > 0 && DOCUMENT_EXTENSIONS.includes(name.slice(dot));
}
