// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import type { Logger, WritableLevel } from '@blackbear/telemetry';
import type { EndpointDenyReason } from './endpoint.js';
import type { SourceStatus } from './policy.js';
import type { ApprovalOutcome, ApprovalScope } from './approval.js';
import type { ToolCategory } from './modes.js';
import type { ToolDenyReason } from './permissions.js';

/**
 * Security-relevant events. Every one is written to the local log as a
 * `category: "security"` record, independent of the diagnostic log level.
 * Fields are limited to identifiers (hosts, tool names, model IDs, counts):
 * never prompts, file contents, tool arguments or secrets.
 */
export type SecurityAuditEvent =
  | {
      type: 'policy.loaded';
      adminStatus: SourceStatus;
      adminOverride: boolean;
      userStatus: SourceStatus;
      allowedEndpointCount: number;
      allowedToolCount: number;
      noteCount: number;
    }
  | { type: 'policy.invalid'; source: 'admin' | 'user'; issueCount: number }
  | { type: 'policy.override_ignored'; reason: 'system_policy_present' }
  | { type: 'endpoint.allowed'; scheme: string; host: string; port: number }
  | { type: 'endpoint.denied'; reason: EndpointDenyReason; host?: string; port?: number }
  | { type: 'endpoint.redirect_blocked'; host: string; status: number }
  | { type: 'model.denied'; model: string }
  | { type: 'tool.allowed'; tool: string; callId: string }
  | { type: 'tool.denied'; tool: string; callId: string; reason: ToolDenyReason | 'unknown_tool' }
  | { type: 'approval.requested'; tool: string; callId: string; category: ToolCategory }
  | {
      type: 'approval.resolved';
      tool: string;
      callId: string;
      approved: boolean;
      by: ApprovalOutcome['by'];
      scope?: ApprovalScope;
    }
  /** `pattern` is the matched deny-list entry; the requested path is not recorded. */
  | { type: 'file.sensitive_blocked'; tool: string; callId: string; pattern: string }
  | { type: 'tool.secret_masked'; tool: string; callId: string; count: number }
  | { type: 'secret.missing'; envName: string };

export type SecurityAuditType = SecurityAuditEvent['type'];

const LEVEL: Record<SecurityAuditType, WritableLevel> = {
  'policy.loaded': 'info',
  'policy.invalid': 'error',
  'policy.override_ignored': 'warn',
  'endpoint.allowed': 'info',
  'endpoint.denied': 'warn',
  'endpoint.redirect_blocked': 'warn',
  'model.denied': 'warn',
  'tool.allowed': 'info',
  'tool.denied': 'warn',
  'approval.requested': 'info',
  'approval.resolved': 'info',
  'file.sensitive_blocked': 'warn',
  'tool.secret_masked': 'warn',
  'secret.missing': 'warn',
};

export function recordAudit(logger: Logger, event: SecurityAuditEvent, opId?: string): void {
  const { type, ...data } = event;
  logger.security(LEVEL[type], `security.${type}`, { opId, data });
}
