// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { UserConfigSchema } from '@blackbear/policy';

/**
 * The server of examples/config.example.json. Installers up to 0.9.2 copied
 * that example to the user config, so a PC may still run with this address
 * and model although nobody chose them.
 */
export const EXAMPLE_BASE_URL = 'http://10.0.0.5:8000/v1';
export const EXAMPLE_MODEL = 'Qwen/Qwen2.5-Coder-32B-Instruct';

/** examples/config.example.json as shipped (a test keeps the two equal). */
export const EXAMPLE_CONFIG = {
  provider: {
    type: 'openai-compatible',
    server: 'vllm',
    baseUrl: EXAMPLE_BASE_URL,
    model: EXAMPLE_MODEL,
    timeoutMs: 60000,
    stream: true,
    toolCalling: false,
  },
  agent: { mode: 'manual' },
  logging: { level: 'info' },
  restrictions: { disabledTools: [], deniedFiles: [], approval: { read: 'ask' } },
  session: { enabled: true, retentionDays: 30 },
} as const;

type Json = Record<string, unknown>;

/** A byte order mark some editors put at the start of a JSON file. */
const LEADING_BOM = new RegExp('^' + String.fromCharCode(0xfeff));

const isObject = (v: unknown): v is Json =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

function sameJson(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((v, i) => sameJson(v, b[i]));
  }
  if (isObject(a) && isObject(b)) {
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every((k) => sameJson(a[k], b[k]));
  }
  return a === b;
}

/** A provider still on the installer example's server and model. */
export function isExampleProvider(provider: unknown): boolean {
  return (
    isObject(provider) &&
    provider['baseUrl'] === EXAMPLE_BASE_URL &&
    provider['model'] === EXAMPLE_MODEL
  );
}

/** `target` with the keys only `source` has added, at every depth. */
function fillMissing(target: Json, source: Json): Json {
  const out: Json = { ...target };
  for (const [k, v] of Object.entries(source)) {
    if (!(k in out)) out[k] = v;
    else if (isObject(out[k]) && isObject(v)) out[k] = fillMissing(out[k], v);
  }
  return out;
}

/** The example provider without the server the person never chose. */
function withoutExampleServer(provider: Json): Json {
  const chosen = new Set(['baseUrl', 'model', 'server', 'connection', 'toolCalling']);
  return Object.fromEntries(Object.entries(provider).filter(([k]) => !chosen.has(k)));
}

/**
 * A user config that still carries the installer example, brought onto the
 * admin's starting config: an untouched example becomes the admin's config;
 * an edited one keeps the person's values, takes the admin's provider (or
 * none, so the admin default or the /server add guide applies) and gains the
 * admin keys it lacks.
 */
export function mergeExampleConfig(user: Json, seed: Json | null): Json {
  if (seed && sameJson(user, EXAMPLE_CONFIG)) return seed;
  const provider = isObject(seed?.['provider'])
    ? seed['provider']
    : withoutExampleServer(isObject(user['provider']) ? user['provider'] : {});
  const merged = seed ? fillMissing(user, seed) : { ...user };
  return { ...merged, provider };
}

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, 'utf8').replace(LEADING_BOM, '')) as unknown;
}

/** The admin's config.json next to the policy, when it is valid. */
function readSeed(seed: string, notices: string[]): Json | null {
  if (!existsSync(seed)) return null;
  try {
    const value = readJson(seed);
    if (isObject(value) && UserConfigSchema.safeParse(value).success) return value;
  } catch {
    // Reported below like a schema error.
  }
  notices.push(`관리자 기본 설정이 올바르지 않아 쓰지 않았습니다: ${seed}`);
  return null;
}

/**
 * The admin's plain `config.json` in the policy folder (ADR 0027): copied on
 * first run, and merged into a user config that still has the installer
 * example (ADR 0031). Any other user config is the person's and stays.
 */
export function seedUserConfig(userPath: string, policyDir: string, notices: string[]): void {
  const seedPath = join(policyDir, 'config.json');
  if (resolve(seedPath) === resolve(userPath)) return;
  if (!existsSync(userPath)) {
    const seed = readSeed(seedPath, notices);
    if (!seed) return;
    try {
      mkdirSync(dirname(userPath), { recursive: true });
      // wx: never over a config that appeared meanwhile; owner-only where the OS has modes.
      writeFileSync(userPath, readFileSync(seedPath, 'utf8').replace(LEADING_BOM, ''), {
        flag: 'wx',
        mode: 0o600,
      });
      notices.push(`관리자 기본 설정으로 시작합니다: ${userPath}`);
    } catch {
      notices.push(`관리자 기본 설정을 복사하지 못했습니다: ${seedPath}`);
    }
    return;
  }
  let user: unknown;
  try {
    user = readJson(userPath);
  } catch {
    return; // loadUserConfig reports a broken file.
  }
  if (!isObject(user) || !isExampleProvider(user['provider'])) return;
  const seed = readSeed(seedPath, notices);
  const merged = mergeExampleConfig(user, seed);
  if (!UserConfigSchema.safeParse(merged).success) return;
  const backup = `${userPath}.example-backup`;
  try {
    copyFileSync(userPath, backup);
    writeFileSync(userPath, `${JSON.stringify(merged, null, 2)}\n`, { mode: 0o600 });
  } catch {
    notices.push(`설치 예시 설정을 고치지 못했습니다: ${userPath}`);
    return;
  }
  notices.push(
    seed
      ? `설치 예시 설정(${EXAMPLE_BASE_URL})을 관리자 기본 설정과 합쳤습니다: ${userPath} (이전 파일: ${backup})`
      : `설치 예시 설정의 LLM 서버(${EXAMPLE_BASE_URL})를 지웠습니다: ${userPath} (이전 파일: ${backup})`,
  );
}
