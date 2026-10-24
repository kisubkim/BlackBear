// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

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

export interface ApprovalRequest {
  tool: string;
  category: ToolCategory;
  /** Short, display-only description of the call (e.g. a path). Never logged. */
  summary: string;
}

/** "once" = this call only; "session" = this tool until the session ends. */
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

export type ApprovalOutcome =
  | { allowed: true; by: 'policy' | 'session' | 'user'; scope?: ApprovalScope }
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
  /** Tools approved for the rest of the session. */
  private readonly sessionGrants = new Set<string>();

  constructor(
    private readonly rules: ApprovalRules,
    private readonly port: ApprovalPort,
  ) {}

  rule(category: ToolCategory): ApprovalRule {
    return this.rules[category] ?? 'ask';
  }

  async authorize(request: ApprovalRequest, signal: AbortSignal): Promise<ApprovalOutcome> {
    const rule = this.rule(request.category);
    if (rule === 'deny') return { allowed: false, by: 'policy' };
    if (rule === 'allow') return { allowed: true, by: 'policy' };
    if (this.sessionGrants.has(request.tool)) return { allowed: true, by: 'session' };
    if (!this.port.interactive) return { allowed: false, by: 'non_interactive' };
    const answer = await this.port.request(request, signal);
    if (!answer.approved) return { allowed: false, by: 'user' };
    if (answer.scope === 'session') this.sessionGrants.add(request.tool);
    return { allowed: true, by: 'user', scope: answer.scope };
  }

  /** Forgets session approvals (new conversation). */
  reset(): void {
    this.sessionGrants.clear();
  }
}
