// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { dirname, join, resolve } from 'node:path';
import { seedUserConfig } from './seed-config.js';
import { BlackbearError, ErrorCode } from '@blackbear/shared';
import {
  Logger,
  lastAuditHash,
  OtlpHttpExporter,
  RotatingFileSink,
  Telemetry,
  pruneLogFiles,
} from '@blackbear/telemetry';
import { windowsPolicyTrust } from '@blackbear/tools';
import {
  ENDPOINT_REASON_TEXT,
  PERSONAL_POLICY_FILE,
  personalModeBlocked,
  formatEndpoint,
  defaultUserConfigPath,
  evaluateEndpoint,
  isModelAllowed,
  loadAdminPolicy,
  loadUserConfig,
  recordAudit,
  resolvePolicy,
  systemPolicyPath,
  userHomeDir,
} from '@blackbear/policy';
import type {
  AdminPolicyLoad,
  EffectivePolicy,
  OtlpPolicy,
  TrustCheck,
  UserConfig,
  UserConfigLoad,
} from '@blackbear/policy';
import type { AgentMode } from '@blackbear/policy';
import type { LogLevel } from '@blackbear/telemetry';
import type { Io } from './io.js';
import { MockProvider, OpenAICompatibleProvider } from '@blackbear/providers';
import type { LlmProvider, ModelInfo, ProviderChunk } from '@blackbear/providers';

/** Start-up choices that override the user config (CLI flags or editor settings). */
export interface RuntimeOptions {
  /** Path to the user config file (overrides BLACKBEAR_CONFIG and the default). */
  config?: string | undefined;
  /** Use the in-process mock provider (no network). */
  mock?: boolean;
  model?: string | undefined;
  baseUrl?: string | undefined;
  logLevel?: LogLevel | undefined;
  /** Mode to start in (still limited by the admin policy). */
  mode?: AgentMode | undefined;
}

export interface Runtime {
  admin: AdminPolicyLoad;
  user: UserConfigLoad;
  /** User config with CLI overrides applied. */
  config: UserConfig;
  policy: EffectivePolicy;
  logger: Logger;
  /** Folder of the log files, and the file written now. */
  logDir: string;
  logFile: string;
  io: Io;
  /** Product version, reported to the collector and to editor clients. */
  version: string;
  /** What was set up for the person at start (ADR 0027), for the screen. */
  notices: string[];
  /** The company policy location of this PC (personal mode and backups look there). */
  systemPolicyPath: string;
}

export interface RuntimeDeps {
  /** Test hook: replaces the OS-managed admin policy location. */
  systemPolicyPath?: string;
  /** Test hook: who may change the policy files (default: Windows ACLs, POSIX owner/mode). */
  policyTrust?: TrustCheck;
  fetch?: typeof fetch;
  /** Product version (the CLI passes its own); defaults to 0.0.0. */
  version?: string;
}

function applyOverrides(config: UserConfig, options: RuntimeOptions): UserConfig {
  const provider = { ...config.provider };
  if (options.mock) provider.type = 'mock';
  if (options.model !== undefined) provider.model = options.model;
  if (options.baseUrl !== undefined) {
    provider.baseUrl = options.baseUrl;
    // An explicit server address means a real provider, unless --mock was also given.
    if (!options.mock) provider.type = 'openai-compatible';
  }
  const logging = { ...config.logging };
  if (options.logLevel !== undefined) logging.level = options.logLevel;
  const agent = { ...config.agent };
  if (options.mode !== undefined) agent.mode = options.mode;
  return { ...config, provider, logging, agent };
}

/**
 * The admin's starting LLM server (`defaults.provider`, ADR 0027) when the
 * user's config names none, or one the policy does not allow. An explicit
 * `--base-url` or `--mock` is left as it is.
 */
function withDefaultProvider(
  config: UserConfig,
  policy: EffectivePolicy,
  options: RuntimeOptions,
  notices: string[],
): UserConfig {
  const d = policy.defaultProvider;
  const p = config.provider;
  if (!d || p.type === 'mock' || options.baseUrl !== undefined) return config;
  if (p.baseUrl && evaluateEndpoint(p.baseUrl, policy.network).allowed) return config;
  if (p.baseUrl) {
    notices.push(
      `설정의 LLM 서버(${p.baseUrl})를 정책이 허용하지 않아 관리자 기본 서버(${d.baseUrl})를 씁니다.`,
    );
  }
  const provider = { ...p };
  delete provider.connection;
  provider.server = d.server;
  provider.baseUrl = d.baseUrl;
  // A model the person picked stays unless it belonged to the refused server.
  const model = options.model ?? (p.baseUrl ? (d.model ?? p.model) : (p.model ?? d.model));
  if (model) provider.model = model;
  if (d.toolCalling !== undefined) provider.toolCalling = d.toolCalling;
  if (d.contextTokens !== undefined) provider.contextTokens = d.contextTokens;
  if (d.apiKeyEnv !== undefined) provider.apiKeyEnv = d.apiKeyEnv;
  return { ...config, provider };
}

function logDirPath(config: UserConfig, io: Io): string {
  return config.logging.dir ? resolve(config.logging.dir) : join(userHomeDir(io.env), 'logs');
}

/**
 * Loads admin policy and user config, resolves the effective policy and sets
 * up logging. Throws BB_CONFIG_INVALID for an unusable user config; an
 * invalid admin policy does not throw but resolves to default deny.
 */
export function loadRuntime(options: RuntimeOptions, io: Io, deps: RuntimeDeps = {}): Runtime {
  const admin = loadAdminPolicy({
    // Who may change the policy (ADR 0012): ACLs on Windows, owner/mode elsewhere.
    // A test location (systemPolicyPath) is not ACL-checked unless the test gives a check.
    ...(deps.policyTrust
      ? { trust: deps.policyTrust }
      : process.platform === 'win32' && deps.systemPolicyPath === undefined
        ? { trust: windowsPolicyTrust }
        : {}),
    statePath: join(userHomeDir(io.env), 'policy-state.json'),
    remoteCachePath: join(userHomeDir(io.env), 'policy-remote.json'),
    // Personal mode (ADR 0033): only where no company policy is or is being set up.
    personalPath: join(userHomeDir(io.env), PERSONAL_POLICY_FILE),
    env: io.env,
    ...(deps.systemPolicyPath === undefined ? {} : { systemPath: deps.systemPolicyPath }),
  });
  const systemPath = deps.systemPolicyPath ?? systemPolicyPath(process.platform, io.env);
  const notices: string[] = [];
  if (admin.source.personal === true) {
    notices.push(
      `개인 모드: 회사 정책 없이 이 PC 사용자가 정한 정책(${admin.source.path})으로 동작합니다. 책임은 사용자에게 있습니다.`,
    );
  } else if (admin.source.status === 'absent' && personalModeBlocked(systemPath) === null) {
    notices.push(PERSONAL_MODE_HINT);
  }
  const userPath = options.config ? resolve(io.cwd, options.config) : defaultUserConfigPath(io.env);
  // First run: the admin's plain config.json next to the policy is the starting point.
  if (admin.source.override !== true) {
    seedUserConfig(
      userPath,
      dirname(deps.systemPolicyPath ?? systemPolicyPath(process.platform, io.env)),
      notices,
    );
  }
  const user = loadUserConfig(userPath);
  const overridden = applyOverrides(user.config, options);
  const policy = resolvePolicy({ admin, user: { source: user.source, config: overridden } });
  const config = withDefaultProvider(overridden, policy, options, notices);
  const logDir = logDirPath(config, io);
  // One file per day, a new part when it is full; files past the retention are deleted (ADR 0011).
  const sink = new RotatingFileSink({ dir: logDir, maxBytes: policy.logging.maxFileBytes });
  const logFile = sink.path;
  // Audit records continue the hash chain of the earlier runs (ADR 0012).
  const logger = new Logger({
    level: config.logging.level,
    sink,
    lastAuditHash: lastAuditHash(logDir),
  });
  const pruned = pruneLogFiles(logDir, policy.logging.retentionDays);
  if (pruned.deleted > 0 || pruned.failed > 0) {
    logger.info('logs.pruned', {
      data: { ...pruned, retentionDays: policy.logging.retentionDays },
    });
  }

  if (admin.overrideIgnored) {
    recordAudit(logger, { type: 'policy.override_ignored', reason: 'system_policy_present' });
  }
  if (admin.signatureFailure) {
    recordAudit(logger, { type: 'policy.signature_invalid', reason: admin.signatureFailure });
  }
  if (admin.source.signed) {
    recordAudit(logger, {
      type: 'policy.signed',
      kid: admin.source.signed.kid,
      policyVersion: admin.source.signed.policyVersion,
    });
  }
  if (admin.trust?.level === 'unmanaged') {
    recordAudit(logger, {
      type: 'policy.unmanaged',
      reasonCount: admin.trust.reasons.length,
      override: admin.source.override === true,
    });
  }
  if (admin.source.status === 'invalid') {
    recordAudit(logger, {
      type: 'policy.invalid',
      source: 'admin',
      issueCount: admin.issues.length,
    });
  }
  recordAudit(logger, {
    type: 'policy.loaded',
    adminStatus: admin.source.status,
    adminOverride: admin.source.override === true,
    userStatus: user.source.status,
    allowedEndpointCount: policy.network.allowedEndpoints.length,
    allowedToolCount: policy.tools.allowed.length,
    noteCount: policy.notes.length,
  });
  return {
    admin,
    user,
    config,
    policy,
    logger,
    logDir,
    logFile,
    io,
    version: deps.version ?? '0.0.0',
    notices,
    systemPolicyPath: systemPath,
  };
}

export interface ProviderSetup {
  provider: LlmProvider;
  /** Undefined only when `requireModel` was false and none is configured. */
  model: string | undefined;
  apiKeyMissing: boolean;
  /** No LLM server configured yet (interactive start only): `provider` refuses every call. */
  noServer?: boolean;
  /** Why the configured server or model was refused (interactive start only), with what to do. */
  blocked?: string;
}

/** Shown at start on a PC without any company policy, where personal mode is possible (ADR 0033). */
export const PERSONAL_MODE_HINT =
  '회사 정책이 없어 모든 기능이 막힌 기본 거부 상태입니다. 회사 밖에서 혼자 쓰는 PC라면 /personal on (또는 blackbear personal on)으로 개인 모드를 켜세요. 개인 모드에서는 사용자가 정책을 정하고 그 책임도 사용자에게 있습니다.';

/** What to do first when no LLM server is set (shown at the start of the screen). */
export const NO_SERVER_GUIDE =
  'LLM 서버가 아직 없습니다. 먼저 /server add 를 입력해 OpenAI 호환 서버(vLLM·Ollama·llama.cpp)를 추가하세요. 입력 창에서 주소·이름·모델을 넣거나, 한 줄로: /server add http://<서버>:8000/v1 사내 model=<모델>. 관리자가 정책에 기본 서버(defaults.provider)를 넣어 두면 이 단계가 필요 없습니다.';

/**
 * Stands in until a server is added (`/server add` swaps it out): the screen
 * starts, and anything that needs the model says what to do first.
 */
export class NoServerProvider implements LlmProvider {
  readonly id = 'none';
  readonly label = 'LLM 서버 없음';
  readonly supportsTools = false;
  constructor(private readonly guide: string = NO_SERVER_GUIDE) {}
  listModels(): Promise<ModelInfo[]> {
    return Promise.reject(new BlackbearError(ErrorCode.ConfigMissingValue, this.guide));
  }
  // eslint-disable-next-line require-yield -- refuses before producing anything
  async *streamChat(): AsyncGenerator<ProviderChunk> {
    throw new BlackbearError(ErrorCode.ConfigMissingValue, this.guide);
  }
}

/**
 * What to do when the policy refuses the configured server or model, by the
 * kind of policy in place: none (personal mode is the way on a PC of one's
 * own), personal (add the server), or the company's (ask the admin).
 */
export function refusedGuide(runtime: Runtime, refused: string): string {
  const admin = runtime.admin.source;
  if (admin.personal === true) {
    return `${refused} 개인 모드입니다: /server add <주소> 로 서버를 넣으면 개인 정책의 허용 목록에 더해집니다.`;
  }
  if (admin.status !== 'loaded' && personalModeBlocked(runtime.systemPolicyPath) === null) {
    return `${refused} 이 PC에는 회사 정책이 없어 모든 서버가 막힌 기본 거부 상태입니다. 회사 밖에서 혼자 쓰는 PC라면 /personal on (터미널: blackbear personal on) 으로 개인 모드를 켜고 흑곰을 다시 시작하세요. 설정에 있는 서버도 허용 목록에 함께 넣습니다.`;
  }
  const allowed = runtime.policy.network.allowedEndpoints.map(formatEndpoint);
  return `${refused} 관리자 정책이 허용한 서버${allowed.length > 0 ? `: ${allowed.join(', ')}` : '가 없습니다'}. /server add 로 허용된 서버를 넣거나 관리자에게 문의하세요(blackbear doctor).`;
}

/** Throws BB_POLICY_ENDPOINT_* unless `url` is allowed by the effective policy. */
export function assertEndpointAllowed(url: string, runtime: Runtime, opId?: string): void {
  const decision = evaluateEndpoint(url, runtime.policy.network);
  if (decision.allowed) return;
  const where = decision.endpoint
    ? { host: decision.endpoint.host, port: decision.endpoint.port }
    : {};
  recordAudit(runtime.logger, { type: 'endpoint.denied', reason: decision.reason, ...where }, opId);
  const invalid = decision.endpoint === undefined;
  throw new BlackbearError(
    invalid ? ErrorCode.PolicyEndpointInvalid : ErrorCode.PolicyEndpointDenied,
    `엔드포인트가 거부되었습니다: ${ENDPOINT_REASON_TEXT[decision.reason]}${
      runtime.admin.source.status !== 'loaded' &&
      personalModeBlocked(runtime.systemPolicyPath) === null
        ? '. 이 PC에는 회사 정책이 없습니다. 혼자 쓰는 PC라면 blackbear personal on 으로 개인 모드를 켜세요'
        : ''
    }`,
    { details: { reason: decision.reason } },
  );
}

/**
 * Builds the configured provider after the policy checks. No request is sent
 * to an endpoint that is not allowlisted; the same check also runs before
 * every individual request (guard), so later URL changes cannot bypass it.
 */
export function createProvider(
  runtime: Runtime,
  deps: RuntimeDeps = {},
  requireModel = true,
  /** Interactive start: without a server, start with NoServerProvider instead of failing. */
  allowNoServer = false,
): ProviderSetup {
  const { config, policy, logger, io } = runtime;
  const p = config.provider;

  if (p.type === 'mock') {
    return {
      provider: new MockProvider({ chunkDelayMs: 12 }),
      model: p.model ?? 'mock-echo',
      apiKeyMissing: false,
    };
  }
  if (!p.baseUrl && allowNoServer) {
    return {
      provider: new NoServerProvider(),
      model: '(서버 없음)',
      apiKeyMissing: false,
      noServer: true,
    };
  }
  if (!p.baseUrl) {
    throw new BlackbearError(
      ErrorCode.ConfigMissingValue,
      'provider.baseUrl이 설정되지 않았습니다. 설정 파일이나 --base-url로 지정하거나, --mock을 사용하세요.',
    );
  }
  if (requireModel && !p.model) {
    throw new BlackbearError(
      ErrorCode.ConfigMissingValue,
      'provider.model이 설정되지 않았습니다. `blackbear model list`로 확인 후 설정 파일이나 -m으로 지정하세요.',
    );
  }

  // At an interactive start a refused server or model opens the screen with guidance
  // instead of an error before it (a PC without any policy must still reach /personal on).
  const refused = (message: string): ProviderSetup => {
    const guide = refusedGuide(runtime, message);
    return {
      provider: new NoServerProvider(guide),
      model: '(서버 없음)',
      apiKeyMissing: false,
      noServer: true,
      blocked: guide,
    };
  };
  const decision = evaluateEndpoint(p.baseUrl, policy.network);
  try {
    assertEndpointAllowed(p.baseUrl, runtime);
  } catch (error) {
    if (!allowNoServer || decision.allowed) throw error;
    return refused(
      `설정의 LLM 서버(${p.baseUrl})를 정책이 허용하지 않습니다(${ENDPOINT_REASON_TEXT[decision.reason]}).`,
    );
  }
  if (decision.allowed) {
    const { scheme, host, port } = decision.endpoint;
    recordAudit(logger, { type: 'endpoint.allowed', scheme, host, port });
  }

  if (p.model && !isModelAllowed(p.model, policy)) {
    recordAudit(logger, { type: 'model.denied', model: p.model });
    if (allowNoServer) return refused(`설정의 모델(${p.model})을 정책이 허용하지 않습니다.`);
    throw new BlackbearError(
      ErrorCode.PolicyModelDenied,
      `관리자 정책이 허용하지 않은 모델입니다: ${p.model}`,
    );
  }

  let apiKey: string | undefined;
  let apiKeyMissing = false;
  if (p.apiKeyEnv) {
    apiKey = io.env[p.apiKeyEnv];
    if (!apiKey) {
      apiKeyMissing = true;
      recordAudit(logger, { type: 'secret.missing', envName: p.apiKeyEnv });
    }
  }

  const host = decision.allowed ? decision.endpoint.host : '';
  const provider = new OpenAICompatibleProvider({
    baseUrl: p.baseUrl,
    model: p.model ?? '',
    timeoutMs: p.timeoutMs,
    stream: p.stream,
    toolCalling: p.toolCalling,
    apiKey,
    guard: (url) => assertEndpointAllowed(url, runtime),
    onRedirectBlocked: (status) =>
      recordAudit(logger, { type: 'endpoint.redirect_blocked', host, status }),
    logger,
    name: p.server,
    ...(deps.fetch ? { fetch: deps.fetch } : {}),
  });
  return { provider, model: p.model, apiKeyMissing };
}

/** Collector request headers from environment variables, and the variables that are empty. */
export function otlpHeaders(
  otlp: OtlpPolicy,
  env: Readonly<Record<string, string | undefined>>,
): { headers: Record<string, string>; missing: string[] } {
  const headers: Record<string, string> = {};
  const missing: string[] = [];
  for (const [header, envName] of Object.entries(otlp.headersEnv)) {
    const value = env[envName];
    if (value) headers[header] = value;
    else missing.push(envName);
  }
  return { headers, missing };
}

/**
 * Traces and metrics (ADR 0011). Without a collector in the admin policy the
 * numbers stay in memory for /status and nothing is sent anywhere.
 */
export function createTelemetry(runtime: Runtime, deps: RuntimeDeps = {}): Telemetry {
  const otlp = runtime.policy.telemetry.otlp;
  if (!otlp) return Telemetry.local();
  const { logger, io } = runtime;
  const { headers, missing } = otlpHeaders(otlp, io.env);
  for (const envName of missing) recordAudit(logger, { type: 'secret.missing', envName });
  const url = new URL(otlp.endpoint);
  recordAudit(logger, {
    type: 'telemetry.export_enabled',
    scheme: url.protocol.replace(':', ''),
    host: url.hostname,
    port: Number(url.port || (url.protocol === 'https:' ? 443 : 80)),
  });
  const telemetry = new Telemetry({
    exporter: new OtlpHttpExporter({
      tracesUrl: otlp.tracesUrl,
      metricsUrl: otlp.metricsUrl,
      logsUrl: otlp.logsUrl,
      headers,
      serviceVersion: runtime.version,
      ...(deps.fetch ? { fetch: deps.fetch } : {}),
    }),
    intervalMs: otlp.intervalMs,
    onExport: (result, sent) => {
      logger.log(result.ok ? 'debug' : 'warn', 'telemetry.exported', {
        data: { ok: result.ok, status: result.status, error: result.error, ...sent },
      });
    },
  });
  // A copy of every audit record outside the PC (ADR 0012), when the admin asks for it.
  if (otlp.auditLogs) logger.forwardAudit((record) => telemetry.audit(record));
  return telemetry;
}
