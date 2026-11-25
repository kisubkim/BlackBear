// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { parseArgs } from 'node:util';
import { isLogLevel } from '@blackbear/telemetry';
import type { LogLevel } from '@blackbear/telemetry';
import { AGENT_MODES, isAgentMode } from '@blackbear/policy';
import { parseServerAdd } from '@blackbear/tui';
import type { ServerAddOptions } from '@blackbear/tui';
import type { AgentMode } from '@blackbear/policy';

export interface GlobalOptions {
  /** Path to the user config file (overrides BLACKBEAR_CONFIG and the default). */
  config?: string;
  /** Use the in-process mock provider (no network). */
  mock: boolean;
  model?: string;
  baseUrl?: string;
  logLevel?: LogLevel;
  /** Mode to start in (still limited by the admin policy). */
  mode?: AgentMode;
  json: boolean;
  /** Session ID (or unique prefix) to resume. */
  resume?: string;
  /** Resume the latest session of this workspace. */
  continueLatest: boolean;
  /** Do not store this conversation. */
  ephemeral: boolean;
  /** `sessions list/delete`: all workspaces / all sessions. */
  all: boolean;
  /** `skill add`: put the skills in place without asking again. */
  yes: boolean;
}

export type Command =
  | { name: 'interactive' }
  | { name: 'help'; topic?: string }
  | { name: 'version' }
  | { name: 'doctor' }
  | { name: 'model-list' }
  | { name: 'config-show' }
  | { name: 'config-check'; file: string }
  | { name: 'policy-show' }
  | { name: 'policy-check'; file: string }
  | { name: 'policy-prompt'; file?: string }
  | { name: 'policy-keygen'; folder: string; kid?: string }
  | { name: 'policy-sign'; args: string[] }
  | { name: 'policy-pull' }
  | { name: 'audit-verify' }
  | { name: 'update'; checkOnly: boolean }
  | { name: 'release-sign'; args: string[] }
  | { name: 'personal'; action: 'on' | 'off' | 'status' }
  | { name: 'mcp-hash'; files: string[] }
  | { name: 'skill'; action: 'add' | 'update' | 'remove' | 'sources'; arg?: string }
  | { name: 'backup'; file?: string }
  | { name: 'backup-list' }
  | { name: 'restore'; which: string }
  | { name: 'ask'; prompt: string }
  | { name: 'serve' }
  | { name: 'sessions-list' }
  | { name: 'sessions-delete'; id?: string }
  | { name: 'server-list' }
  | { name: 'server-add'; url: string; options: ServerAddOptions }
  | { name: 'server-use'; serverName: string }
  | { name: 'server-remove'; serverName: string };

export type ParseResult =
  { ok: true; command: Command; options: GlobalOptions } | { ok: false; message: string };

export const COMMAND_TOPICS = [
  'doctor',
  'model',
  'server',
  'config',
  'policy',
  'audit',
  'update',
  'release',
  'personal',
  'mcp',
  'skill',
  'backup',
  'ask',
  'serve',
  'sessions',
] as const;

const OPTIONS = {
  help: { type: 'boolean', short: 'h' },
  version: { type: 'boolean', short: 'v' },
  config: { type: 'string', short: 'c' },
  mock: { type: 'boolean' },
  model: { type: 'string', short: 'm' },
  'base-url': { type: 'string' },
  'log-level': { type: 'string' },
  mode: { type: 'string' },
  json: { type: 'boolean' },
  resume: { type: 'string', short: 'r' },
  continue: { type: 'boolean' },
  ephemeral: { type: 'boolean' },
  all: { type: 'boolean' },
  yes: { type: 'boolean', short: 'y' },
  stdio: { type: 'boolean' },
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

  const options: GlobalOptions = {
    mock: values.mock ?? false,
    json: values.json ?? false,
    continueLatest: values.continue ?? false,
    ephemeral: values.ephemeral ?? false,
    all: values.all ?? false,
    yes: values.yes ?? false,
  };
  if (values.resume !== undefined) options.resume = values.resume;
  if (options.resume !== undefined && options.continueLatest) {
    return fail('--resume과 --continue는 함께 쓸 수 없습니다');
  }
  if (options.ephemeral && (options.resume !== undefined || options.continueLatest)) {
    return fail('--ephemeral은 --resume/--continue와 함께 쓸 수 없습니다');
  }
  if (values.config !== undefined) options.config = values.config;
  if (values.model !== undefined) options.model = values.model;
  if (values['base-url'] !== undefined) options.baseUrl = values['base-url'];
  if (values['log-level'] !== undefined) {
    const level = values['log-level'];
    if (!isLogLevel(level))
      return fail(`--log-level 값이 올바르지 않습니다: ${level} (debug|info|warn|error|silent)`);
    options.logLevel = level;
  }

  if (values.mode !== undefined) {
    const mode = values.mode;
    if (!isAgentMode(mode)) {
      return fail(`--mode 값이 올바르지 않습니다: ${mode} (${AGENT_MODES.join('|')})`);
    }
    options.mode = mode;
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
      if (sub === 'check') {
        const file = rest[0];
        if (file === undefined)
          return fail('검사할 설정 파일이 필요합니다: blackbear config check <파일>');
        return noExtra(3, { name: 'config-check', file });
      }
      return fail(
        sub === undefined
          ? 'config 하위 명령이 필요합니다: show, check'
          : `알 수 없는 config 하위 명령: ${sub}`,
      );
    case 'policy':
      if (sub === 'show') return noExtra(2, { name: 'policy-show' });
      if (sub === 'check') {
        const file = rest[0];
        if (file === undefined)
          return fail('검사할 정책 파일이 필요합니다: blackbear policy check <파일>');
        return noExtra(3, { name: 'policy-check', file });
      }
      if (sub === 'keygen') {
        const folder = rest[0];
        if (folder === undefined)
          return fail('키를 만들 폴더가 필요합니다: blackbear policy keygen <폴더> [키 ID]');
        return noExtra(4, { name: 'policy-keygen', folder, ...(rest[1] ? { kid: rest[1] } : {}) });
      }
      if (sub === 'sign') return noExtra(7, { name: 'policy-sign', args: rest });
      if (sub === 'pull') return noExtra(2, { name: 'policy-pull' });
      if (sub === 'prompt') {
        return noExtra(3, { name: 'policy-prompt', ...(rest[0] ? { file: rest[0] } : {}) });
      }
      return fail(
        sub === undefined
          ? 'policy 하위 명령이 필요합니다: show, check, prompt, keygen, sign, pull'
          : `알 수 없는 policy 하위 명령: ${sub}`,
      );
    case 'audit':
      if (sub === 'verify') return noExtra(2, { name: 'audit-verify' });
      return fail(
        sub === undefined
          ? 'audit 하위 명령이 필요합니다: verify'
          : `알 수 없는 audit 하위 명령: ${sub}`,
      );
    case 'update':
      if (sub === undefined) return ok({ name: 'update', checkOnly: false });
      if (sub === 'check') return noExtra(2, { name: 'update', checkOnly: true });
      return fail(`알 수 없는 update 하위 명령: ${sub} (check)`);
    case 'skill':
      if (sub === 'add' || sub === 'remove') {
        if (rest[0] === undefined)
          return fail(`blackbear skill ${sub} <${sub === 'add' ? '주소' : '이름'}>`);
        return noExtra(3, { name: 'skill', action: sub, arg: rest[0] });
      }
      if (sub === 'update')
        return noExtra(3, {
          name: 'skill',
          action: 'update',
          ...(rest[0] ? { arg: rest[0] } : {}),
        });
      if (sub === undefined || sub === 'sources')
        return noExtra(2, { name: 'skill', action: 'sources' });
      return fail(`알 수 없는 skill 하위 명령: ${sub} (add, update, remove, sources)`);
    case 'mcp':
      if (sub === 'hash') {
        if (rest.length === 0)
          return fail('해시를 낼 파일이 필요합니다: blackbear mcp hash <파일>...');
        return ok({ name: 'mcp-hash', files: rest });
      }
      return fail(
        sub === undefined
          ? 'mcp 하위 명령이 필요합니다: hash'
          : `알 수 없는 mcp 하위 명령: ${sub} (hash)`,
      );
    case 'personal':
      if (sub === undefined || sub === 'status')
        return noExtra(2, { name: 'personal', action: 'status' });
      if (sub === 'on' || sub === 'off') return noExtra(2, { name: 'personal', action: sub });
      return fail(`알 수 없는 personal 하위 명령: ${sub} (on, off, status)`);
    case 'backup':
      if (sub === 'list') return noExtra(2, { name: 'backup-list' });
      return noExtra(2, { name: 'backup', ...(sub ? { file: sub } : {}) });
    case 'restore':
      if (sub === undefined)
        return fail(
          '되돌릴 백업이 필요합니다: blackbear restore <번호|파일> (목록: blackbear backup list)',
        );
      return noExtra(2, { name: 'restore', which: sub });
    case 'release':
      if (sub === 'sign') return noExtra(6, { name: 'release-sign', args: rest });
      return fail(
        sub === undefined
          ? 'release 하위 명령이 필요합니다: sign'
          : `알 수 없는 release 하위 명령: ${sub}`,
      );
    case 'sessions':
      if (sub === 'list') return noExtra(2, { name: 'sessions-list' });
      if (sub === 'delete') {
        const id = rest[0];
        if (id === undefined && !options.all) {
          return fail('삭제할 세션 ID 또는 --all이 필요합니다: blackbear sessions delete <ID>');
        }
        if (id !== undefined && options.all) return fail('세션 ID와 --all은 함께 쓸 수 없습니다');
        return noExtra(
          3,
          id === undefined ? { name: 'sessions-delete' } : { name: 'sessions-delete', id },
        );
      }
      return fail(
        sub === undefined
          ? 'sessions 하위 명령이 필요합니다: list, delete'
          : `알 수 없는 sessions 하위 명령: ${sub}`,
      );
    case 'server': {
      if (sub === undefined || sub === 'list') return noExtra(2, { name: 'server-list' });
      if (sub === 'add') {
        const parsedAdd = parseServerAdd(rest);
        if (!parsedAdd.ok) return fail(parsedAdd.message);
        return ok({ name: 'server-add', url: parsedAdd.url, options: parsedAdd.options });
      }
      if (sub === 'use' || sub === 'remove') {
        const target = rest[0];
        if (target === undefined)
          return fail(`연결 이름이 필요합니다: blackbear server ${sub} <이름>`);
        return noExtra(
          3,
          sub === 'use'
            ? { name: 'server-use', serverName: target }
            : { name: 'server-remove', serverName: target },
        );
      }
      return fail(`알 수 없는 server 하위 명령: ${sub} (list, add, use, remove)`);
    }
    case 'ask': {
      const prompt = [sub, ...rest]
        .filter((p) => p !== undefined)
        .join(' ')
        .trim();
      if (prompt === '') return fail('ask에는 질문 텍스트가 필요합니다: blackbear ask "질문"');
      return ok({ name: 'ask', prompt });
    }
    case 'serve':
      // Only stdio exists; the flag keeps room for other transports and matches editor conventions.
      if (values.stdio !== true)
        return fail('serve에는 --stdio가 필요합니다: blackbear serve --stdio');
      return noExtra(1, { name: 'serve' });
    default:
      return fail(`알 수 없는 명령입니다: ${head}`);
  }
}
