// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { MODE_TOOL_CATEGORIES, RESEARCH_CAPABILITIES, isResearch } from './modes.js';
import type { AgentMode, ToolCategory } from './modes.js';
import type { EffectivePolicy, ModelProfile } from './policy.js';
import { mcpServerOf } from './mcp.js';

/** `mcp`: a tool of an MCP server in the admin policy (ADR 0035), not Blackbear's own. */
export type ToolTrust = 'builtin' | 'mcp' | 'untrusted';

/** Capabilities a tool declares. `shell.exec` is never grantable until OS enforcement exists. */
export type ToolCapability =
  | 'time.read'
  | 'fs.read'
  | 'fs.write'
  | 'git.read'
  | 'git.write'
  | 'shell.exec'
  | 'web.access'
  /** Asks the person a question (ask_user, ADR 0019); no effect outside the conversation. */
  | 'user.ask'
  /** Runs read-only sub-agents (delegate_tasks, ADR 0024); they get only read and web tools. */
  | 'agent.delegate'
  /** Reads skill instructions (use_skill, ADR 0029); only from the skill folders the policy allows. */
  | 'skills.read'
  /** Calls a tool of an MCP server the admin listed (ADR 0035). */
  | 'mcp.call';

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
  | 'isolation_unavailable'
  | 'web_disabled'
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
  // Commands run only when the admin turned execution on and an isolation (or
  // "none", if the admin allows it) is available here (ADR 0006).
  if (tool.capabilities.includes('shell.exec')) {
    if (policy.execution.shell !== 'enabled') return { allowed: false, reason: 'shell_disabled' };
    if (policy.execution.isolation === null) {
      return { allowed: false, reason: 'isolation_unavailable' };
    }
  }
  // The web tools need a search server in the admin policy (ADR 0009).
  if (tool.capabilities.includes('web.access') && policy.web.search === null) {
    return { allowed: false, reason: 'web_disabled' };
  }
  // MCP tools (ADR 0035): the admin allows a whole server in mcp.servers, not names in tools.allowed.
  const mcp = tool.trust === 'mcp' && tool.capabilities.includes('mcp.call');
  if (mcp) {
    const server = mcpServerOf(tool.name);
    if (server === null || !policy.mcp.servers.some((s) => s.name === server)) {
      return { allowed: false, reason: 'not_allowlisted' };
    }
  } else {
    if (tool.trust !== 'builtin') return { allowed: false, reason: 'untrusted_disabled' };
    if (!policy.tools.allowed.includes(tool.name)) {
      return { allowed: false, reason: 'not_allowlisted' };
    }
    if (!scope.profile.tools.includes(tool.name)) {
      return { allowed: false, reason: 'model_not_permitted' };
    }
  }
  if (!MODE_TOOL_CATEGORIES[scope.mode].includes(tool.category)) {
    return { allowed: false, reason: 'mode_not_permitted' };
  }
  // Research reaches the web, so nothing that reads the workspace beyond the
  // research folder (Git) or runs commands is offered there (ADR 0021 §8).
  if (
    isResearch(scope.mode) &&
    !tool.capabilities.every((c) => RESEARCH_CAPABILITIES.includes(c))
  ) {
    return { allowed: false, reason: 'mode_not_permitted' };
  }
  return { allowed: true };
}

export const TOOL_REASON_TEXT: Record<ToolDenyReason, string> = {
  shell_disabled: '관리자 정책이 명령 실행을 허용하지 않습니다(execution.shell)',
  isolation_unavailable: '이 PC에서 쓸 수 있는 실행 위치(격리)가 없습니다',
  web_disabled: '관리자 정책에 웹 검색 서버가 없습니다(web.search)',
  untrusted_disabled: '신뢰되지 않은 도구 실행은 비활성화되어 있습니다',
  not_allowlisted: '관리자 정책이 허용하지 않은 도구입니다',
  model_not_permitted: '이 모델의 보안 프로필이 허용하지 않은 도구입니다',
  mode_not_permitted: '현재 모드에서 허용되지 않는 도구입니다',
};
