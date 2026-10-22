// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { parseArgs } from 'node:util';
import { isLogLevel } from '@blackbear/telemetry';
import type { LogLevel } from '@blackbear/telemetry';

export interface GlobalOptions {
  /** Path to the user config file (overrides BLACKBEAR_CONFIG and the default). */
  config?: string;
  /** Use the in-process mock provider (no network). */
  mock: boolean;
  model?: string;
  baseUrl?: string;
  logLevel?: LogLevel;
  json: boolean;
}

export type Command =
  | { name: 'interactive' }
  | { name: 'help'; topic?: string }
  | { name: 'version' }
  | { name: 'doctor' }
  | { name: 'model-list' }
  | { name: 'config-show' }
  | { name: 'policy-show' }
  | { name: 'ask'; prompt: string };

export type ParseResult =
  { ok: true; command: Command; options: GlobalOptions } | { ok: false; message: string };

export const COMMAND_TOPICS = ['doctor', 'model', 'config', 'policy', 'ask'] as const;

const OPTIONS = {
  help: { type: 'boolean', short: 'h' },
  version: { type: 'boolean', short: 'v' },
  config: { type: 'string', short: 'c' },
  mock: { type: 'boolean' },
  model: { type: 'string', short: 'm' },
  'base-url': { type: 'string' },
  'log-level': { type: 'string' },
  json: { type: 'boolean' },
} as const;

function fail(message: string): ParseResult {
  return { ok: false, message };
}

/** Pure argv parser (argv excludes `node` and the script path). */
export function parseCli(argv: readonly string[]): ParseResult {
  let parsed: ReturnType<
    typeof parseArgs<{ options: typeof OPTIONS; allowPositionals: true; strict: true }>
  >;
  try {
    parsed = parseArgs({ args: [...argv], options: OPTIONS, allowPositionals: true, strict: true });
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return fail(`잘못된 옵션입니다: ${detail}`);
  }
  const { values, positionals } = parsed;

  const options: GlobalOptions = { mock: values.mock ?? false, json: values.json ?? false };
  if (values.config !== undefined) options.config = values.config;
  if (values.model !== undefined) options.model = values.model;
  if (values['base-url'] !== undefined) options.baseUrl = values['base-url'];
  if (values['log-level'] !== undefined) {
    const level = values['log-level'];
    if (!isLogLevel(level))
      return fail(`--log-level 값이 올바르지 않습니다: ${level} (debug|info|warn|error|silent)`);
    options.logLevel = level;
  }

  const ok = (command: Command): ParseResult => ({ ok: true, command, options });
  const [head, sub, ...rest] = positionals;

  if (values.version) return ok({ name: 'version' });
  if (values.help) return ok(head === undefined ? { name: 'help' } : { name: 'help', topic: head });

  const noExtra = (count: number, command: Command): ParseResult =>
    positionals.length > count
      ? fail(`불필요한 인자입니다: ${positionals.slice(count).join(' ')}`)
      : ok(command);

  switch (head) {
    case undefined:
      return ok({ name: 'interactive' });
    case 'help':
      return noExtra(2, sub === undefined ? { name: 'help' } : { name: 'help', topic: sub });
    case 'version':
      return noExtra(1, { name: 'version' });
    case 'doctor':
      return noExtra(1, { name: 'doctor' });
    case 'model':
      if (sub === 'list') return noExtra(2, { name: 'model-list' });
      return fail(
        sub === undefined
          ? 'model 하위 명령이 필요합니다: list'
          : `알 수 없는 model 하위 명령: ${sub}`,
      );
    case 'config':
      if (sub === 'show') return noExtra(2, { name: 'config-show' });
      return fail(
        sub === undefined
          ? 'config 하위 명령이 필요합니다: show'
          : `알 수 없는 config 하위 명령: ${sub}`,
      );
    case 'policy':
      if (sub === 'show') return noExtra(2, { name: 'policy-show' });
      return fail(
        sub === undefined
          ? 'policy 하위 명령이 필요합니다: show'
          : `알 수 없는 policy 하위 명령: ${sub}`,
      );
    case 'ask': {
      const prompt = [sub, ...rest]
        .filter((p) => p !== undefined)
        .join(' ')
        .trim();
      if (prompt === '') return fail('ask에는 질문 텍스트가 필요합니다: blackbear ask "질문"');
      return ok({ name: 'ask', prompt });
    }
    default:
      return fail(`알 수 없는 명령입니다: ${head}`);
  }
}
