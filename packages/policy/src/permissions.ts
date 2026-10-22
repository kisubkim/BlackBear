// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import type { EffectivePolicy } from './policy.js';

export type ToolTrust = 'builtin' | 'untrusted';

/** Capabilities a tool declares. `shell.exec` is never grantable in Phase 1. */
export type ToolCapability = 'time.read' | 'fs.read' | 'shell.exec';

export interface ToolPermissionSubject {
  name: string;
  trust: ToolTrust;
  capabilities: readonly ToolCapability[];
}

export type ToolDenyReason = 'shell_disabled' | 'untrusted_disabled' | 'not_allowlisted';

export type ToolDecision = { allowed: true } | { allowed: false; reason: ToolDenyReason };

/**
 * Explicit permission check run before every tool invocation (and before a
 * tool is even advertised to the model). Locks are checked first, so no
 * allowlist entry can re-enable shell or untrusted tools.
 */
export function evaluateToolPermission(
  tool: ToolPermissionSubject,
  policy: EffectivePolicy,
): ToolDecision {
  // `execution` is typed as the literal 'disabled', so these locks are unconditional.
  if (tool.capabilities.includes('shell.exec')) return { allowed: false, reason: 'shell_disabled' };
  if (tool.trust !== 'builtin') return { allowed: false, reason: 'untrusted_disabled' };
  if (!policy.tools.allowed.includes(tool.name))
    return { allowed: false, reason: 'not_allowlisted' };
  return { allowed: true };
}

export const TOOL_REASON_TEXT: Record<ToolDenyReason, string> = {
  shell_disabled: '셸 실행은 Phase 1에서 비활성화되어 있습니다',
  untrusted_disabled: '신뢰되지 않은 도구 실행은 비활성화되어 있습니다',
  not_allowlisted: '관리자 정책이 허용하지 않은 도구입니다',
};
