// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { createHash } from 'node:crypto';
import type { Logger, WritableLevel } from '@blackbear/telemetry';
import type { SignatureFailure } from './signing.js';
import type { EndpointDenyReason } from './endpoint.js';
import type { SourceStatus } from './policy.js';
import type { ApprovalOutcome, ApprovalScope } from './approval.js';
import type { ToolCategory } from './modes.js';
import type { ToolDenyReason } from './permissions.js';
import type { Isolation } from './execution.js';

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
  /** The policy could be changed by a user (ADR 0012); applied but without a guarantee. */
  | { type: 'policy.unmanaged'; reasonCount: number; override: boolean }
  /** A signed policy was refused: default deny (ADR 0012). */
  | { type: 'policy.signature_invalid'; reason: SignatureFailure }
  | { type: 'policy.signed'; kid: string; policyVersion: number }
  /** The policy server was asked (ADR 0016): versions and reasons only, never the address. */
  | { type: 'policy.remote_fetched'; ok: boolean; policyVersion?: number; reason?: string }
  | { type: 'endpoint.allowed'; scheme: string; host: string; port: number }
  | { type: 'endpoint.denied'; reason: EndpointDenyReason; host?: string; port?: number }
  | { type: 'endpoint.redirect_blocked'; host: string; status: number }
  | { type: 'model.denied'; model: string }
  | { type: 'tool.allowed'; tool: string; callId: string }
  | {
      type: 'tool.denied';
      tool: string;
      callId: string;
      reason: ToolDenyReason | 'unknown_tool' | 'web_off' | 'ask_unavailable';
    }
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
  /**
   * File writes. `pathHash` is the first 12 hex digits of the SHA-256 of the
   * workspace-relative path: it links the records of one file without naming it.
   */
  | {
      type: 'file.write_requested';
      tool: string;
      callId: string;
      pathHash: string;
      created: boolean;
      added: number;
      removed: number;
    }
  | {
      type: 'file.written';
      tool: string;
      callId: string;
      pathHash: string;
      added: number;
      removed: number;
      by: ApprovalOutcome['by'];
    }
  | {
      type: 'file.write_rejected';
      tool: string;
      callId: string;
      pathHash: string;
      reason: FileWriteRejectReason;
    }
  | { type: 'file.undone'; pathHash: string; deleted: boolean }
  /** A commit made by git_commit; the message and paths are not recorded. */
  | { type: 'git.committed'; tool: string; callId: string; fileCount: number; commit: string }
  /** One sub-agent of a delegate_tasks call finished (ADR 0024); no task text. */
  | {
      type: 'agent.subagent';
      callId: string;
      index: number;
      total: number;
      status: string;
      iterations: number;
      model: string;
    }
  /** A command run by run_command; never the command text or its output (only a hash). */
  | {
      type: 'exec.finished';
      tool: string;
      callId: string;
      isolation: Isolation;
      exitCode: number | null;
      durationMs: number;
      outputBytes: number;
      commandHash: string;
    }
  /**
   * A command asked to reach a host outside the allowlist (ADR 0021 §3). The
   * host is recorded as a hash only; `by` says who decided.
   */
  | {
      type: 'exec.network_asked';
      tool: string;
      callId: string;
      hostHash: string;
      port: number;
      approved: boolean;
      by: 'user' | 'session' | 'nobody';
    }
  /** web_search: never the query (only a hash) and how many results came back. */
  | { type: 'web.searched'; tool: string; callId: string; queryHash: string; results: number }
  /** web_fetch: only the host, the HTTP status and the size, never the address path or content. */
  | {
      type: 'web.fetched';
      tool: string;
      callId: string;
      host: string;
      status: number;
      bytes: number;
    }
  | { type: 'secret.missing'; envName: string }
  /** Traces and metrics go to the collector named in the admin policy (ADR 0011). */
  | { type: 'telemetry.export_enabled'; scheme: string; host: string; port: number }
  /** A file the user pasted with Alt+V (path as a hash only). */
  | {
      type: 'attachment.added';
      kind: 'text' | 'image';
      pathHash: string;
      outsideWorkspace: boolean;
      bytes: number;
      masked: number;
    }
  | {
      type: 'attachment.refused';
      pathHash: string;
      reason: 'sensitive' | 'outside_workspace' | 'binary' | 'too_large' | 'unreadable';
    }
  /** Update check against the admin's mirror (ADR 0015): versions only, never the address. */
  | { type: 'update.checked'; current: string; latest: string | null; signed: boolean; ok: boolean }
  | { type: 'update.verified'; version: string; signed: boolean; kid?: string }
  | { type: 'update.rejected'; version: string | null; reason: string }
  | { type: 'update.installed'; version: string; kind: 'windows' | 'linux'; ok: boolean }
  /** Personal mode turned on or off by the person (ADR 0033). */
  | { type: 'personal.changed'; on: boolean }
  /** Settings and policy backed up or restored (ADR 0034): counts only, never contents. */
  | { type: 'backup.created'; files: number }
  | { type: 'backup.restored'; files: number; policyFiles: number };

/** Why a prepared write was not carried out. */
export type FileWriteRejectReason = 'approval' | 'conflict' | 'failed';

export type SecurityAuditType = SecurityAuditEvent['type'];

const LEVEL: Record<SecurityAuditType, WritableLevel> = {
  'policy.loaded': 'info',
  'policy.invalid': 'error',
  'policy.override_ignored': 'warn',
  'policy.unmanaged': 'warn',
  'policy.signature_invalid': 'error',
  'policy.signed': 'info',
  'policy.remote_fetched': 'info',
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
  'file.write_requested': 'info',
  'file.written': 'info',
  'file.write_rejected': 'warn',
  'file.undone': 'info',
  'git.committed': 'info',
  'agent.subagent': 'info',
  'exec.finished': 'info',
  'exec.network_asked': 'warn',
  'web.searched': 'info',
  'web.fetched': 'info',
  'secret.missing': 'warn',
  'telemetry.export_enabled': 'info',
  'attachment.added': 'info',
  'attachment.refused': 'warn',
  'update.checked': 'info',
  'update.verified': 'info',
  'update.rejected': 'warn',
  'update.installed': 'info',
  'personal.changed': 'warn',
  'backup.created': 'info',
  'backup.restored': 'warn',
};

export function recordAudit(logger: Logger, event: SecurityAuditEvent, opId?: string): void {
  const { type, ...data } = event;
  logger.security(LEVEL[type], `security.${type}`, { opId, data });
}

/** First 12 hex digits of the SHA-256 of a workspace-relative path (see `file.*` events). */
export function auditPathHash(relativePath: string): string {
  return createHash('sha256').update(relativePath).digest('hex').slice(0, 12);
}
