// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import type { ToolCategory } from './modes.js';

/**
 * Approval mode: how a turn proceeds, independent of the agent mode (which
 * decides what may be done at all). It only decides whether a call the
 * policy already permits runs without asking (ADR 0005 §8).
 *
 * Final behaviour = the strictest of: built-in locks, the admin category rule,
 * the admin's `approvalModes`, the model profile's `maxApprovalMode`, and the
 * user's choice.
 */
export const APPROVAL_MODES = ['manual', 'auto-edit', 'auto'] as const;
export type ApprovalMode = (typeof APPROVAL_MODES)[number];

export const APPROVAL_MODE_LABEL: Record<ApprovalMode, string> = {
  manual: '수동',
  'auto-edit': '편집 자동',
  auto: '자동',
};

export const APPROVAL_MODE_DESCRIPTION: Record<ApprovalMode, string> = {
  manual: '파일 쓰기마다 승인',
  'auto-edit': '파일 쓰기는 자동 적용, 그 밖에는 승인',
  auto: '파일 쓰기 자동, 커밋·명령 실행도 관리자가 허용하면 자동',
};

/**
 * Categories that may run without a question in each mode, provided the
 * admin rule for the category is "allow". Commands (`execute`) run without a
 * question only in "auto" (ADR 0006 C, replacing ADR 0005 §8 rule 1).
 */
const AUTO_CATEGORIES: Record<ApprovalMode, readonly ToolCategory[]> = {
  manual: ['read'],
  'auto-edit': ['read', 'write'],
  auto: ['read', 'write', 'commit', 'execute'],
};

export function approvalModeRank(mode: ApprovalMode): number {
  return APPROVAL_MODES.indexOf(mode);
}

export function isApprovalMode(value: string): value is ApprovalMode {
  return (APPROVAL_MODES as readonly string[]).includes(value);
}

/** True when `mode` lets calls of `category` proceed without asking (if the admin allows it). */
export function proceedsAutomatically(mode: ApprovalMode, category: ToolCategory): boolean {
  return AUTO_CATEGORIES[mode].includes(category);
}

/**
 * Modes the user can pick: listed by the admin and within the model's
 * ceiling. `manual` is always available, since it only asks more.
 */
export function selectableApprovalModes(
  adminModes: readonly ApprovalMode[],
  maxApprovalMode: ApprovalMode,
): ApprovalMode[] {
  return APPROVAL_MODES.filter(
    (m) =>
      m === 'manual' ||
      (adminModes.includes(m) && approvalModeRank(m) <= approvalModeRank(maxApprovalMode)),
  );
}

/** The requested mode if selectable, otherwise the most permissive selectable one below it. */
export function effectiveApprovalMode(
  requested: ApprovalMode,
  adminModes: readonly ApprovalMode[],
  maxApprovalMode: ApprovalMode,
): ApprovalMode {
  const allowed = selectableApprovalModes(adminModes, maxApprovalMode).filter(
    (m) => approvalModeRank(m) <= approvalModeRank(requested),
  );
  return allowed.at(-1) ?? 'manual';
}
