// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

/**
 * Stable error codes. Codes are part of the public contract: logs, exit
 * reporting and tests match on them, so never rename an existing code.
 */
export const ErrorCode = {
  Internal: 'BB_INTERNAL',

  CliUsage: 'BB_CLI_USAGE',
  CliNotTty: 'BB_CLI_NOT_TTY',

  ConfigReadFailed: 'BB_CONFIG_READ_FAILED',
  ConfigInvalid: 'BB_CONFIG_INVALID',
  ConfigMissingValue: 'BB_CONFIG_MISSING_VALUE',

  PolicyReadFailed: 'BB_POLICY_READ_FAILED',
  PolicyInvalid: 'BB_POLICY_INVALID',
  PolicyEndpointInvalid: 'BB_POLICY_ENDPOINT_INVALID',
  PolicyEndpointDenied: 'BB_POLICY_ENDPOINT_DENIED',
  PolicyModelDenied: 'BB_POLICY_MODEL_DENIED',
  PolicyToolDenied: 'BB_POLICY_TOOL_DENIED',
  PolicyFileDenied: 'BB_POLICY_FILE_DENIED',
  ApprovalDenied: 'BB_APPROVAL_DENIED',

  ProviderUnauthorized: 'BB_PROVIDER_UNAUTHORIZED',
  ProviderNotFound: 'BB_PROVIDER_NOT_FOUND',
  ProviderBadRequest: 'BB_PROVIDER_BAD_REQUEST',
  ProviderRateLimited: 'BB_PROVIDER_RATE_LIMITED',
  ProviderServerError: 'BB_PROVIDER_SERVER_ERROR',
  ProviderHttpError: 'BB_PROVIDER_HTTP_ERROR',
  ProviderRedirectBlocked: 'BB_PROVIDER_REDIRECT_BLOCKED',
  ProviderBadResponse: 'BB_PROVIDER_BAD_RESPONSE',
  ProviderNetwork: 'BB_PROVIDER_NETWORK',
  ProviderTimeout: 'BB_PROVIDER_TIMEOUT',
  ProviderCancelled: 'BB_PROVIDER_CANCELLED',

  AgentMaxIterations: 'BB_AGENT_MAX_ITERATIONS',
  /** The model kept repeating the same tool call (same tool, same arguments). */
  AgentRepeatedCalls: 'BB_AGENT_REPEATED_CALLS',
  /** Tool calls kept failing or being refused, and nobody chose to go on. */
  AgentConsecutiveFailures: 'BB_AGENT_CONSECUTIVE_FAILURES',
  AgentTimeout: 'BB_AGENT_TIMEOUT',
  AgentCancelled: 'BB_AGENT_CANCELLED',

  ToolNotFound: 'BB_TOOL_NOT_FOUND',
  ToolArgsInvalid: 'BB_TOOL_ARGS_INVALID',
  ToolFailed: 'BB_TOOL_FAILED',
  /** The file changed between the approval preview (or the last read) and the write. */
  FileConflict: 'BB_FILE_CONFLICT',
  /** /undo refused: nothing to undo, or the file was changed after Blackbear wrote it. */
  UndoRefused: 'BB_UNDO_REFUSED',

  SessionStoreFailed: 'BB_SESSION_STORE_FAILED',
  SessionNotFound: 'BB_SESSION_NOT_FOUND',
  SessionDisabled: 'BB_SESSION_DISABLED',
  /** A research session cannot be reopened where research mode is not available (ADR 0021 §8). */
  SessionModeUnavailable: 'BB_SESSION_MODE_UNAVAILABLE',
} as const;

export type ErrorCode = (typeof ErrorCode)[keyof typeof ErrorCode];

/** Only primitive, non-sensitive values may be attached to an error. */
export type SafeDetails = Readonly<Record<string, string | number | boolean | null>>;

export interface BlackbearErrorOptions {
  cause?: unknown;
  details?: SafeDetails;
  opId?: string;
  retryable?: boolean;
  /**
   * Sanitized text from an external system (e.g. the LLM server's error
   * message). Shown on screen to help diagnose, but never written to logs.
   */
  hint?: string;
}

/**
 * The only error type that crosses package boundaries. `message` is shown to
 * the user, so it must never contain prompts, source code, response bodies or
 * secrets.
 */
export class BlackbearError extends Error {
  readonly code: ErrorCode;
  readonly details: SafeDetails;
  readonly opId: string | undefined;
  readonly retryable: boolean;
  readonly hint: string | undefined;

  constructor(code: ErrorCode, message: string, options: BlackbearErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'BlackbearError';
    this.code = code;
    this.details = options.details ?? {};
    this.opId = options.opId;
    this.retryable = options.retryable ?? false;
    this.hint = options.hint;
  }
}

export function isBlackbearError(value: unknown): value is BlackbearError {
  return value instanceof BlackbearError;
}

/**
 * Normalizes anything thrown into a BlackbearError. Messages of unknown errors
 * are deliberately not propagated: they may embed file contents or payloads.
 */
export function toBlackbearError(
  value: unknown,
  fallback: ErrorCode = ErrorCode.Internal,
): BlackbearError {
  if (value instanceof BlackbearError) return value;
  const name = value instanceof Error ? value.name : typeof value;
  return new BlackbearError(fallback, '예기치 않은 오류가 발생했습니다.', {
    cause: value,
    details: { errorName: name },
  });
}

/** User-facing one-line summary, e.g. `[BB_POLICY_ENDPOINT_DENIED] ...`. */
export function formatError(error: BlackbearError): string {
  const op = error.opId ? ` (op: ${error.opId})` : '';
  const hint = error.hint ? `\n  서버 메시지: ${error.hint}` : '';
  return `[${error.code}] ${error.message}${op}${hint}`;
}
