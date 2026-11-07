// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { MODE_TOOL_CATEGORIES, proceedsAutomatically } from './modes.js';
import type { AgentMode, ToolCategory } from './modes.js';

/**
 * Approval engine: after a tool call passed the permission check
 * (permissions.ts), decides whether it runs right away, needs the user's
 * approval, or is refused. Asking goes through an `ApprovalPort` (TUI
 * dialog, non-interactive refusal, test double).
 */

export const APPROVAL_RULES = ['allow', 'ask', 'deny'] as const;

/** Categories that have an approval rule (admin `modes.approval`, user `restrictions.approval`). */
export const APPROVAL_CATEGORIES = ['read', 'write', 'commit', 'execute', 'network'] as const;
export type ApprovalRule = (typeof APPROVAL_RULES)[number];

/** Strictness order used to combine rules: a later layer can only move right. */
export function stricterRule(a: ApprovalRule, b: ApprovalRule): ApprovalRule {
  return APPROVAL_RULES.indexOf(a) >= APPROVAL_RULES.indexOf(b) ? a : b;
}

/** Rules per tool category. Categories without tools in this build are absent and default to "ask". */
export type ApprovalRules = Readonly<Partial<Record<ToolCategory, ApprovalRule>>>;

/**
 * The change a write call would make, shown in the approval question so the
 * person approves what will actually be written. Display only: never logged.
 */
export interface ChangePreview {
  /** Workspace-relative path with "/" separators. */
  path: string;
  created: boolean;
  added: number;
  removed: number;
  /** Unified-diff style rows: "@@ …", " context", "-removed", "+added". */
  lines: readonly string[];
}

export interface ApprovalRequest {
  tool: string;
  category: ToolCategory;
  /** Short, display-only description of the call (e.g. a path). Never logged. */
  summary: string;
  /**
   * Commands only: a key unique to the call, so a command is never approved
   * "for this session". Every other category grants per category.
   */
  grantKey?: string;
  /** Description of the grant for the question ("이 세션 동안 … 허용"). */
  grantLabel?: string;
  preview?: ChangePreview;
  /** Text shown with the question for calls that are not file edits (e.g. a commit). Display only. */
  details?: { title: string; lines: readonly string[] };
}

/** "once" = this call only; "session" = the request's grant (tool or file) until the session ends. */
export type ApprovalScope = 'once' | 'session';

export type ApprovalAnswer = { approved: true; scope: ApprovalScope } | { approved: false };

export interface ApprovalPort {
  /** Whether a person can answer (false for one-shot and CI runs: "ask" then means deny). */
  readonly interactive: boolean;
  request(request: ApprovalRequest, signal: AbortSignal): Promise<ApprovalAnswer>;
}

/** Port for non-interactive runs: every request is refused. */
export const NON_INTERACTIVE_APPROVALS: ApprovalPort = {
  interactive: false,
  request: () => Promise.resolve({ approved: false }),
};

/**
 * Who let the call run: `policy` = the category runs without asking in every
 * mode (read), `auto` = the mode made it automatic,
 * `session` = an earlier "for this session" answer, `user` = asked just now.
 */
export type ApprovalOutcome =
  | { allowed: true; by: 'policy' | 'auto' | 'session' | 'user'; scope?: ApprovalScope }
  | { allowed: false; by: 'policy' | 'user' | 'non_interactive' };

export const APPROVAL_DENY_TEXT: Record<
  Extract<ApprovalOutcome, { allowed: false }>['by'],
  string
> = {
  policy: '정책이 이 종류의 도구 실행을 금지합니다',
  user: '사용자가 승인하지 않았습니다',
  non_interactive: '승인이 필요하지만 비대화형 실행이라 거부했습니다',
};

/** What a call does in a mode: runs on its own, asks, is refused, or is not offered at all. */
export type ModeOutcome = 'auto' | 'ask' | 'deny' | 'off';

/**
 * The combined effect of a mode and the rule for a category (ADR 0007): the
 * mode decides what is offered and what proceeds on its own, the rule caps it.
 */
export function modeOutcome(
  mode: AgentMode,
  category: ToolCategory,
  rule: ApprovalRule,
): ModeOutcome {
  if (!MODE_TOOL_CATEGORIES[mode].includes(category)) return 'off';
  if (rule !== 'allow') return rule;
  return proceedsAutomatically(mode, category) ? 'auto' : 'ask';
}

/** What a "for this session" answer covers, shown in the question. */
const SESSION_GRANT_LABEL: Partial<Record<ToolCategory, string>> = {
  read: '모든 읽기',
  write: '모든 파일 쓰기',
  commit: '커밋',
  network: '웹 검색·페이지 열기',
};

const CATEGORY_LABEL: Record<(typeof APPROVAL_CATEGORIES)[number], string> = {
  read: '읽기',
  write: '파일 쓰기',
  commit: '커밋',
  execute: '명령 실행',
  network: '웹 검색',
};

export const MODE_OUTCOME_LABEL: Record<ModeOutcome, string> = {
  auto: '자동',
  ask: '승인',
  deny: '금지',
  off: '없음',
};

/**
 * One line telling what a mode does under the effective rules, e.g.
 * "읽기 자동 · 파일 쓰기 자동 · 커밋 승인". Only categories that have usable
 * tools (`available`) are listed; Plan's writes read "문서 쓰기".
 */
export function describeMode(
  mode: AgentMode,
  rules: ApprovalRules,
  available: ReadonlySet<ToolCategory>,
): string {
  const research = mode === 'research';
  const parts = APPROVAL_CATEGORIES.filter((c) => available.has(c))
    // Research never runs commands or commits; saying "없음" for them adds nothing.
    .filter((c) => !research || MODE_TOOL_CATEGORIES.research.includes(c))
    .map((c) => {
      const outcome = modeOutcome(mode, c, rules[c] ?? 'ask');
      const label =
        outcome !== 'off' && research && c === 'read'
          ? '조사 폴더 읽기'
          : outcome !== 'off' && research && c === 'write'
            ? '조사 폴더에 문서 쓰기'
            : mode === 'plan' && c === 'write' && outcome !== 'off'
              ? '문서 쓰기'
              : CATEGORY_LABEL[c];
      return `${label} ${MODE_OUTCOME_LABEL[outcome]}`;
    });
  return parts.length > 0 ? parts.join(' · ') : '쓸 수 있는 도구 없음';
}

export class ApprovalEngine {
  /** Grants (tool names or files) approved for the rest of the session. */
  private readonly sessionGrants = new Set<string>();

  constructor(
    private readonly rules: ApprovalRules,
    private readonly port: ApprovalPort,
  ) {}

  /** The admin rule (after user narrowing) for a category: the ceiling. */
  rule(category: ToolCategory): ApprovalRule {
    return this.rules[category] ?? 'ask';
  }

  /**
   * What happens to a call of `category` in `mode`: the rule is the ceiling,
   * and "allow" only skips the question when the mode proceeds
   * automatically for that category. "ask" always asks.
   */
  decide(category: ToolCategory, mode: AgentMode): ApprovalRule {
    const rule = this.rule(category);
    if (rule !== 'allow') return rule;
    return proceedsAutomatically(mode, category) ? 'allow' : 'ask';
  }

  /**
   * `automatic`: the call proceeds without a question in every mode, as long as
   * the rule for its category is "allow" (project files, ADR 0008). An admin
   * "ask" or "deny" still applies.
   */
  async authorize(
    request: ApprovalRequest,
    signal: AbortSignal,
    mode: AgentMode = 'plan',
    automatic = false,
  ): Promise<ApprovalOutcome> {
    const decision =
      automatic && this.rule(request.category) === 'allow'
        ? 'allow'
        : this.decide(request.category, mode);
    if (decision === 'deny') return { allowed: false, by: 'policy' };
    if (decision === 'allow') {
      return {
        allowed: true,
        by: proceedsAutomatically('plan', request.category) ? 'policy' : 'auto',
      };
    }
    // "For this session" covers the whole category (all reads, all file writes,
    // ...), so a person answers once per kind of work. Commands stay one
    // question each (ADR 0006): their key is unique per call.
    const key =
      request.category === 'execute'
        ? (request.grantKey ?? request.tool)
        : `category:${request.category}`;
    if (this.sessionGrants.has(key)) return { allowed: true, by: 'session' };
    if (!this.port.interactive) return { allowed: false, by: 'non_interactive' };
    const label = SESSION_GRANT_LABEL[request.category];
    const answer = await this.port.request(
      label === undefined ? request : { ...request, grantLabel: label },
      signal,
    );
    if (!answer.approved) return { allowed: false, by: 'user' };
    if (answer.scope === 'session') this.sessionGrants.add(key);
    return { allowed: true, by: 'user', scope: answer.scope };
  }

  /** Forgets session approvals (new conversation). */
  reset(): void {
    this.sessionGrants.clear();
  }
}
