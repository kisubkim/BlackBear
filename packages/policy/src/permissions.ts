// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { MODE_TOOL_CATEGORIES } from './modes.js';
import type { AgentMode, ToolCategory } from './modes.js';
import type { EffectivePolicy, ModelProfile } from './policy.js';

export type ToolTrust = 'builtin' | 'untrusted';

/** Capabilities a tool declares. `shell.exec` is never grantable until OS enforcement exists. */
export type ToolCapability =
  'time.read' | 'fs.read' | 'fs.write' | 'git.read' | 'git.write' | 'shell.exec';

export interface ToolPermissionSubject {
  name: string;
  trust: ToolTrust;
  category: ToolCategory;
  capabilities: readonly ToolCapability[];
}

/** Model profile and mode the call happens under. */
export interface ToolContextScope {
  profile: ModelProfile;
  mode: AgentMode;
}

export type ToolDenyReason =
  | 'shell_disabled'
  | 'untrusted_disabled'
  | 'not_allowlisted'
  | 'model_not_permitted'
  | 'mode_not_permitted';

export type ToolDecision = { allowed: true } | { allowed: false; reason: ToolDenyReason };

/**
 * Explicit permission check run before every tool invocation (and before a
 * tool is even advertised to the model). Order follows the policy precedence:
 * locks, admin allowlist, model profile, mode. No later step can re-enable
 * what an earlier one denied.
 */
export function evaluateToolPermission(
  tool: ToolPermissionSubject,
  policy: EffectivePolicy,
  scope: ToolContextScope,
): ToolDecision {
  // `execution` is typed as the literal 'disabled', so these locks are unconditional.
  if (tool.capabilities.includes('shell.exec')) return { allowed: false, reason: 'shell_disabled' };
  if (tool.trust !== 'builtin') return { allowed: false, reason: 'untrusted_disabled' };
  if (!policy.tools.allowed.includes(tool.name)) {
    return { allowed: false, reason: 'not_allowlisted' };
  }
  if (!scope.profile.tools.includes(tool.name)) {
    return { allowed: false, reason: 'model_not_permitted' };
  }
  if (!MODE_TOOL_CATEGORIES[scope.mode].includes(tool.category)) {
    return { allowed: false, reason: 'mode_not_permitted' };
  }
  return { allowed: true };
}

export const TOOL_REASON_TEXT: Record<ToolDenyReason, string> = {
  shell_disabled: '셸 실행은 OS 수준 격리가 구현될 때까지 비활성화되어 있습니다',
  untrusted_disabled: '신뢰되지 않은 도구 실행은 비활성화되어 있습니다',
  not_allowlisted: '관리자 정책이 허용하지 않은 도구입니다',
  model_not_permitted: '이 모델의 보안 프로필이 허용하지 않은 도구입니다',
  mode_not_permitted: '현재 에이전트 모드에서 허용되지 않는 도구입니다',
};
