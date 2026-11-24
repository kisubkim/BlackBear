// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { BlackbearError, ErrorCode } from '@blackbear/shared';
import { UserConfigSchema, describeIssues } from './schema.js';
import { parseAdminPolicy } from './policy-file.js';
import { personalModeBlocked } from './personal.js';
import type { AdminPolicy, SchemaIssue, UserConfig } from './schema.js';
import type { PolicySource } from './policy.js';
import {
  SIGNATURE_FAILURE_TEXT,
  SIGNING_FILE,
  signingConfigSchema,
  isSignedPolicy,
  verifySignedPolicy,
} from './signing.js';
import type { SignatureFailure, SigningConfig } from './signing.js';
import { UNCHECKED, posixTrust } from './trust.js';
import type { PolicyTrust, TrustCheck } from './trust.js';

/** Environment variable for a developer/test admin policy; honored only when no system policy exists. */
export const ADMIN_POLICY_OVERRIDE_ENV = 'BLACKBEAR_ADMIN_POLICY';
export const USER_CONFIG_ENV = 'BLACKBEAR_CONFIG';
export const HOME_ENV = 'BLACKBEAR_HOME';

const MAX_FILE_BYTES = 1024 * 1024;

type Env = Readonly<Record<string, string | undefined>>;

/** OS-managed location an administrator deploys `policy.json` to. */
export function systemPolicyPath(
  platform: NodeJS.Platform = process.platform,
  env: Env = process.env,
): string {
  if (platform === 'win32') {
    return join(env['ProgramData'] ?? 'C:\\ProgramData', 'Blackbear', 'policy.json');
  }
  if (platform === 'darwin') return '/Library/Application Support/Blackbear/policy.json';
  return '/etc/blackbear/policy.json';
}

/** Per-user state directory (`~/.blackbear`), overridable with BLACKBEAR_HOME. */
export function userHomeDir(env: Env = process.env): string {
  const override = env[HOME_ENV];
  return override ? resolve(override) : join(homedir(), '.blackbear');
}

export function defaultUserConfigPath(env: Env = process.env): string {
  const override = env[USER_CONFIG_ENV];
  return override ? resolve(override) : join(userHomeDir(env), 'config.json');
}

function readJson(path: string, code: ErrorCode): unknown {
  try {
    if (statSync(path).size > MAX_FILE_BYTES) {
      throw new BlackbearError(code, `파일이 너무 큽니다: ${path}`);
    }
    const text = readFileSync(path, 'utf8').replace(/^\uFEFF/, '');
    return JSON.parse(text) as unknown;
  } catch (err) {
    if (err instanceof BlackbearError) throw err;
    const reason = err instanceof SyntaxError ? 'JSON 구문 오류' : '읽기 실패';
    throw new BlackbearError(code, `${path}: ${reason}`, { cause: err });
  }
}

export interface AdminPolicyLoad {
  source: PolicySource;
  policy: AdminPolicy | null;
  issues: SchemaIssue[];
  /** Set when the override env var was present but ignored. */
  overrideIgnored: boolean;
  /** Whether only administrators can change the policy (ADR 0012); absent without a file. */
  trust?: PolicyTrust;
  /** Why a signed policy was refused (the policy is then invalid: default deny). */
  signatureFailure?: SignatureFailure;
  /** The update mirror named in policy-signing.json (ADR 0028), for a signed policy. */
  signingUpdates?: { source: string; keys: readonly { kid: string; publicKey: string }[] };
}

export interface AdminPolicyLoadOptions {
  env?: Env;
  systemPath?: string;
  /** Checks who may change the policy files; default: POSIX owner/mode, unchecked on Windows. */
  trust?: TrustCheck;
  /** Highest signed policy version seen per key (rollback protection); omitted = not kept. */
  statePath?: string;
  /** Copy fetched from the policy server (ADR 0016); used when it is valid and newer. */
  remoteCachePath?: string;
  /**
   * The person's own policy (personal mode, ADR 0033): used only without a
   * system policy, an override, or a sign that a company manages the PC.
   */
  personalPath?: string;
  now?: Date;
}

/** Where the admin policy is read from: the system location, or the developer override. */
export function adminPolicyLocation(
  options: Pick<AdminPolicyLoadOptions, 'env' | 'systemPath' | 'personalPath'> = {},
): {
  path: string;
  override: boolean;
  overrideIgnored: boolean;
  personal?: boolean;
} {
  const env = options.env ?? process.env;
  const systemPath = options.systemPath ?? systemPolicyPath(process.platform, env);
  const overridePath = env[ADMIN_POLICY_OVERRIDE_ENV];
  if (existsSync(systemPath)) {
    return {
      path: systemPath,
      override: false,
      overrideIgnored: overridePath !== undefined && overridePath !== '',
    };
  }
  if (overridePath) return { path: resolve(overridePath), override: true, overrideIgnored: false };
  const personal = options.personalPath;
  if (personal && existsSync(personal) && personalModeBlocked(systemPath) === null) {
    return { path: personal, override: false, overrideIgnored: false, personal: true };
  }
  return { path: systemPath, override: false, overrideIgnored: false };
}

/** The signed policy kept from the policy server, or undefined. */
export function readRemoteCache(path: string | undefined): unknown {
  if (!path || !existsSync(path)) return undefined;
  try {
    return (JSON.parse(readFileSync(path, 'utf8')) as { signed?: unknown }).signed;
  } catch {
    return undefined;
  }
}

function keyIdOf(raw: unknown): string {
  try {
    const header = JSON.parse(
      Buffer.from(String((raw as { protected?: unknown }).protected ?? ''), 'base64url').toString(
        'utf8',
      ),
    ) as { kid?: unknown };
    return typeof header.kid === 'string' ? header.kid : '';
  } catch {
    return '';
  }
}

/** Highest policy version seen per signing key, kept between runs. */
export function readSeen(path: string | undefined): Record<string, number> {
  if (!path || !existsSync(path)) return {};
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8')) as { versions?: Record<string, unknown> };
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(raw.versions ?? {})) {
      if (typeof v === 'number' && Number.isSafeInteger(v)) out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

function writeSeen(path: string | undefined, seen: Record<string, number>): void {
  if (!path) return;
  try {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${JSON.stringify({ versions: seen }, null, 2)}\n`, { mode: 0o600 });
  } catch {
    // Rollback protection then rests on the admin floor and expiry only.
  }
}

/**
 * Loads the admin policy. A system policy always wins; the override env var
 * exists for development and tests on machines without a managed policy.
 * Invalid policies are reported, never thrown, so the caller can fail closed.
 */
export function loadAdminPolicy(options: AdminPolicyLoadOptions = {}): AdminPolicyLoad {
  const { path, override, overrideIgnored, personal = false } = adminPolicyLocation(options);

  if (!existsSync(path)) {
    return {
      source: { status: 'absent', path, override },
      policy: null,
      issues: [],
      overrideIgnored,
    };
  }
  const signingPath = join(dirname(path), SIGNING_FILE);
  // A personal policy is the person's own: never signed, never checked against company keys.
  const signing = !personal && existsSync(signingPath);
  const check = options.trust ?? (process.platform === 'win32' ? () => UNCHECKED : posixTrust);
  const checked = check(signing ? [path, signingPath] : [path]);
  // The developer override is never managed, whatever its file permissions.
  const trust: PolicyTrust = personal
    ? { level: 'unmanaged', reasons: ['개인 모드: 이 PC 사용자가 정한 정책(ADR 0033)'] }
    : override
      ? {
          level: 'unmanaged',
          reasons: [`${ADMIN_POLICY_OVERRIDE_ENV}로 지정한 개발용 정책`, ...checked.reasons],
        }
      : checked;
  const invalid = (
    message: string,
    where: string,
    failure?: SignatureFailure,
  ): AdminPolicyLoad => ({
    source: { status: 'invalid', path, override, ...(personal ? { personal } : {}) },
    policy: null,
    issues: [{ path: where, message }],
    overrideIgnored,
    trust,
    ...(failure ? { signatureFailure: failure } : {}),
  });
  let raw: unknown;
  try {
    raw = readJson(path, ErrorCode.PolicyReadFailed);
  } catch (err) {
    return invalid(err instanceof BlackbearError ? err.message : '읽기 실패', '(file)');
  }
  let signed: PolicySource['signed'];
  let signingUpdates:
    { source: string; keys: readonly { kid: string; publicKey: string }[] } | undefined;
  if (signing) {
    // With pinned keys, only a policy signed by one of them is accepted (ADR 0012).
    let config: SigningConfig;
    try {
      const parsedConfig = signingConfigSchema.safeParse(
        readJson(signingPath, ErrorCode.PolicyReadFailed),
      );
      if (!parsedConfig.success)
        return invalid(`${SIGNING_FILE} 형식이 올바르지 않습니다`, '(signing)');
      config = parsedConfig.data;
    } catch {
      return invalid(`${SIGNING_FILE}를 읽을 수 없습니다`, '(signing)');
    }
    const seen = readSeen(options.statePath);
    const check = (candidate: unknown) => {
      const kid = keyIdOf(candidate);
      return verifySignedPolicy(candidate, config, {
        ...(options.now ? { now: options.now } : {}),
        ...(seen[kid] !== undefined ? { seenVersion: seen[kid] } : {}),
      });
    };
    const fromFile = check(raw);
    // The policy server's copy (ADR 0016) wins when it is valid and newer than the file.
    const cached = config.remote ? readRemoteCache(options.remoteCachePath) : undefined;
    const fromServer = cached === undefined ? undefined : check(cached);
    const useServer =
      fromServer?.ok === true &&
      (!fromFile.ok || fromServer.value.policyVersion > fromFile.value.policyVersion);
    const verified = useServer && fromServer ? fromServer : fromFile;
    if (!verified.ok) {
      return invalid(SIGNATURE_FAILURE_TEXT[verified.reason], '(signature)', verified.reason);
    }
    const v = verified.value;
    if ((seen[v.kid] ?? 0) < v.policyVersion)
      writeSeen(options.statePath, { ...seen, [v.kid]: v.policyVersion });
    raw = v.policy;
    // Release lists are checked with the policy's own public keys (ADR 0028).
    if (config.updates) signingUpdates = { source: config.updates.source, keys: config.keys };
    signed = {
      kid: v.kid,
      policyVersion: v.policyVersion,
      expiresAt: v.expiresAt.toISOString(),
      origin: useServer ? 'remote' : 'file',
    };
  } else if (isSignedPolicy(raw)) {
    return invalid(`서명된 정책이지만 공개 키 파일(${SIGNING_FILE})이 없습니다`, '(signing)');
  }
  const parsed = parseAdminPolicy(raw);
  if (!parsed.success) {
    return {
      source: { status: 'invalid', path, override, ...(personal ? { personal } : {}) },
      policy: null,
      issues: describeIssues(parsed.error),
      overrideIgnored,
      trust,
    };
  }
  return {
    source: {
      status: 'loaded',
      path,
      override,
      ...(personal ? { personal } : {}),
      schemaVersion: parsed.sourceVersion,
      ...(signed ? { signed } : {}),
    },
    policy: parsed.data,
    issues: [],
    overrideIgnored,
    trust,
    ...(signingUpdates ? { signingUpdates } : {}),
  };
}

export interface UserConfigLoad {
  source: PolicySource;
  config: UserConfig;
}

/**
 * Loads the user configuration. A missing file yields defaults; an invalid
 * file throws BB_CONFIG_INVALID so the CLI refuses to run on a config it
 * cannot interpret.
 */
export function loadUserConfig(path: string): UserConfigLoad {
  if (!existsSync(path)) {
    return { source: { status: 'absent', path }, config: UserConfigSchema.parse({}) };
  }
  const raw = readJson(path, ErrorCode.ConfigReadFailed);
  const parsed = UserConfigSchema.safeParse(raw);
  if (!parsed.success) {
    const issues = describeIssues(parsed.error);
    const list = issues.map((i) => `${i.path}: ${i.message}`).join('; ');
    throw new BlackbearError(
      ErrorCode.ConfigInvalid,
      `사용자 설정이 유효하지 않습니다 (${path}) - ${list}`,
      {
        details: { issueCount: issues.length },
      },
    );
  }
  return { source: { status: 'loaded', path }, config: parsed.data };
}

/**
 * Changes the user configuration file (`/server`, `/model`): reads the raw
 * JSON, applies `change`, validates the result and replaces the file
 * atomically (owner-only on POSIX). The admin policy is not involved; what the
 * file says is still narrowed by it when loaded.
 */
export function updateUserConfigFile(
  path: string,
  change: (raw: Record<string, unknown>) => void,
): UserConfig {
  const current = existsSync(path) ? readJson(path, ErrorCode.ConfigReadFailed) : {};
  if (typeof current !== 'object' || current === null || Array.isArray(current)) {
    throw new BlackbearError(ErrorCode.ConfigInvalid, `사용자 설정이 객체가 아닙니다: ${path}`);
  }
  const raw = current as Record<string, unknown>;
  change(raw);
  const parsed = UserConfigSchema.safeParse(raw);
  if (!parsed.success) {
    const list = describeIssues(parsed.error)
      .map((i) => `${i.path}: ${i.message}`)
      .join('; ');
    throw new BlackbearError(ErrorCode.ConfigInvalid, `설정을 저장하지 않았습니다 - ${list}`);
  }
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(raw, null, 2)}\n`, { mode: 0o600 });
  if (process.platform !== 'win32') chmodSync(tmp, 0o600);
  renameSync(tmp, path);
  return parsed.data;
}
