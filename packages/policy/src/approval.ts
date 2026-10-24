// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { proceedsAutomatically } from './approval-mode.js';
import type { ApprovalMode } from './approval-mode.js';
import type { ToolCategory } from './modes.js';

/**
 * Approval engine: after a tool call passed the permission check
 * (permissions.ts), decides whether it runs right away, needs the user's
 * approval, or is refused. Asking goes through an `ApprovalPort` (TUI
 * dialog, non-interactive refusal, test double).
 */

export const APPROVAL_RULES = ['allow', 'ask', 'deny'] as const;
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
   * What a "for this session" answer covers; defaults to the tool name.
   * Write tools use the file, so approving one file does not approve others.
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
 * approval mode (read), `auto` = the approval mode made it automatic,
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
   * and "allow" only skips the question when the approval mode proceeds
   * automatically for that category. "ask" always asks.
   */
  decide(category: ToolCategory, mode: ApprovalMode): ApprovalRule {
    const rule = this.rule(category);
    if (rule !== 'allow') return rule;
    return proceedsAutomatically(mode, category) ? 'allow' : 'ask';
  }

  async authorize(
    request: ApprovalRequest,
    signal: AbortSignal,
    mode: ApprovalMode = 'manual',
  ): Promise<ApprovalOutcome> {
    const decision = this.decide(request.category, mode);
    if (decision === 'deny') return { allowed: false, by: 'policy' };
    if (decision === 'allow') {
      return {
        allowed: true,
        by: proceedsAutomatically('manual', request.category) ? 'policy' : 'auto',
      };
    }
    const key = request.grantKey ?? request.tool;
    if (this.sessionGrants.has(key)) return { allowed: true, by: 'session' };
    if (!this.port.interactive) return { allowed: false, by: 'non_interactive' };
    const answer = await this.port.request(request, signal);
    if (!answer.approved) return { allowed: false, by: 'user' };
    if (answer.scope === 'session') this.sessionGrants.add(key);
    return { allowed: true, by: 'user', scope: answer.scope };
  }

  /** Forgets session approvals (new conversation). */
  reset(): void {
    this.sessionGrants.clear();
  }
}
