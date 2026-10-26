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
import type { AdminPolicy, SchemaIssue, UserConfig } from './schema.js';
import type { PolicySource } from './policy.js';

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
}

export interface AdminPolicyLoadOptions {
  env?: Env;
  systemPath?: string;
}

/**
 * Loads the admin policy. A system policy always wins; the override env var
 * exists for development and tests on machines without a managed policy.
 * Invalid policies are reported, never thrown, so the caller can fail closed.
 */
export function loadAdminPolicy(options: AdminPolicyLoadOptions = {}): AdminPolicyLoad {
  const env = options.env ?? process.env;
  const systemPath = options.systemPath ?? systemPolicyPath(process.platform, env);
  const overridePath = env[ADMIN_POLICY_OVERRIDE_ENV];

  let path = systemPath;
  let override = false;
  let overrideIgnored = false;
  if (existsSync(systemPath)) {
    overrideIgnored = overridePath !== undefined && overridePath !== '';
  } else if (overridePath) {
    path = resolve(overridePath);
    override = true;
  }

  if (!existsSync(path)) {
    return {
      source: { status: 'absent', path, override },
      policy: null,
      issues: [],
      overrideIgnored,
    };
  }
  let raw: unknown;
  try {
    raw = readJson(path, ErrorCode.PolicyReadFailed);
  } catch (err) {
    const message = err instanceof BlackbearError ? err.message : '읽기 실패';
    return {
      source: { status: 'invalid', path, override },
      policy: null,
      issues: [{ path: '(file)', message }],
      overrideIgnored,
    };
  }
  const parsed = parseAdminPolicy(raw);
  if (!parsed.success) {
    return {
      source: { status: 'invalid', path, override },
      policy: null,
      issues: describeIssues(parsed.error),
      overrideIgnored,
    };
  }
  return {
    source: { status: 'loaded', path, override, schemaVersion: parsed.sourceVersion },
    policy: parsed.data,
    issues: [],
    overrideIgnored,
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
