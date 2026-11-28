// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import type {
  ConfigEntry,
  McpServer,
  ModelEntry,
  PolicyResult,
  ServerEntry,
  SkillEntry,
  UsageResult,
} from './protocol.js';

/**
 * Servers and models in VS Code (ADR 0042): what the picker shows. The
 * choices themselves are checked by Blackbear (policy, model profiles); the
 * extension only lists them and passes the pick on.
 */

export type PickAction =
  | { kind: 'model'; id: string; connection?: string; allowed: boolean }
  | { kind: 'add' }
  | { kind: 'remove' }
  | { kind: 'separator' };

export interface PickRow {
  label: string;
  description?: string;
  action: PickAction;
}

/** Shown by the editor when Blackbear runs without a server. */
export const NO_SERVER_MODEL = '(서버 없음)';

/** Models grouped by server (the current one first), then the server actions. */
export function modelRows(
  models: readonly ModelEntry[],
  servers: readonly ServerEntry[],
): PickRow[] {
  const rows: PickRow[] = [];
  const groups = new Map<string, ModelEntry[]>();
  for (const m of models) {
    const key = m.connection ?? '';
    groups.set(key, [...(groups.get(key) ?? []), m]);
  }
  const order = [...groups.keys()].sort((a, b) => {
    const cur = (k: string) => (groups.get(k)?.some((m) => m.current) ? 0 : 1);
    return cur(a) - cur(b) || a.localeCompare(b);
  });
  for (const key of order) {
    const server = servers.find((s) => s.name === key);
    rows.push({
      label: key === '' ? '지금 서버' : `${key}${server ? ` · ${server.baseUrl}` : ''}`,
      action: { kind: 'separator' },
    });
    for (const m of groups.get(key) ?? []) {
      rows.push({
        label: `${m.current ? '$(check) ' : ''}${m.id}`,
        ...(m.current
          ? { description: '사용 중' }
          : m.allowed
            ? {}
            : { description: '관리자 정책이 허용하지 않음' }),
        action: {
          kind: 'model',
          id: m.id,
          allowed: m.allowed,
          ...(m.connection ? { connection: m.connection } : {}),
        },
      });
    }
  }
  // Saved servers that answered nothing (down, or no longer allowed) are still named.
  const silent = servers.filter((s) => !groups.has(s.name));
  if (silent.length > 0) {
    rows.push({ label: '응답 없는 서버', action: { kind: 'separator' } });
    for (const s of silent) {
      rows.push({
        label: `$(debug-disconnect) ${s.name}`,
        description: s.denied ? `정책이 막음: ${s.denied}` : `${s.baseUrl} 에 연결할 수 없음`,
        action: { kind: 'separator' },
      });
    }
  }
  rows.push({ label: '서버', action: { kind: 'separator' } });
  rows.push({
    label: '$(add) 서버 추가…',
    description: 'vLLM, Ollama, llama.cpp 등 OpenAI 호환 주소',
    action: { kind: 'add' },
  });
  if (servers.some((s) => !s.current)) {
    rows.push({ label: '$(trash) 서버 지우기…', action: { kind: 'remove' } });
  }
  return rows;
}

/** InputBox check for a server address; undefined when it is fine. */
export function checkServerUrl(value: string): string | undefined {
  const text = value.trim();
  if (text === '') return '주소를 입력하세요. 예: http://127.0.0.1:11434/v1';
  try {
    const url = new URL(text);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return 'http:// 또는 https:// 로 시작해야 합니다.';
    }
  } catch {
    return '주소 형식이 아닙니다. 예: http://10.0.0.5:8000/v1';
  }
  return undefined;
}

/** InputBox check for the API key's environment variable name (empty = none). */
export function checkEnvName(value: string): string | undefined {
  const text = value.trim();
  if (text === '' || /^[A-Za-z_][A-Za-z0-9_]*$/.test(text)) return undefined;
  return '환경 변수 이름은 영문·숫자·_ 만 씁니다(키 값 자체는 넣지 마세요).';
}

/** A refusal that personal mode would solve (Blackbear sends this hint, ADR 0042). */
export function wantsPersonalMode(err: unknown): boolean {
  const data = (err as { data?: { code?: unknown; hint?: unknown } }).data;
  return (
    data?.code === 'BB_POLICY_ENDPOINT_DENIED' &&
    typeof data.hint === 'string' &&
    data.hint.includes('personal on')
  );
}

// ---- My settings and the policy (stage 2) ----

export type ConfigAction =
  | { kind: 'setting'; entry: ConfigEntry }
  | { kind: 'policy' }
  | { kind: 'file' }
  | { kind: 'servers' }
  | { kind: 'skills' }
  | { kind: 'mcp' }
  | { kind: 'usage' }
  | { kind: 'separator' };

export interface ConfigRow {
  label: string;
  description?: string;
  detail?: string;
  action: ConfigAction;
}

/** /config as a list: each setting with its value in effect, then the related views. */
export function configRows(settings: readonly ConfigEntry[]): ConfigRow[] {
  const rows: ConfigRow[] = [
    { label: '내 설정 (관리자 정책보다 넓어지지 않음)', action: { kind: 'separator' } },
  ];
  for (const entry of settings) {
    rows.push({
      label: entry.label,
      description: `지금 ${entry.effective}`,
      detail: `내 값: ${entry.mine} · 관리자: ${entry.admin} · ${entry.applies}`,
      action: { kind: 'setting', entry },
    });
  }
  rows.push(
    { label: '더 보기', action: { kind: 'separator' } },
    { label: '$(server) 서버·모델…', action: { kind: 'servers' } },
    { label: '$(book) 스킬…', action: { kind: 'skills' } },
    { label: '$(plug) MCP 서버…', action: { kind: 'mcp' } },
    {
      label: '$(pulse) 사용 현황',
      description: '모델, context, 도구, 정책, 세션',
      action: { kind: 'usage' },
    },
    {
      label: '$(shield) 적용 중인 정책 보기',
      description: '관리자 정책과 내 설정을 합친 결과',
      action: { kind: 'policy' },
    },
    { label: '$(go-to-file) 설정 파일 열기', action: { kind: 'file' } },
  );
  return rows;
}

/** InputBox check for a free-form setting (whole numbers): Blackbear checks the range. */
export function checkSettingValue(value: string): string | undefined {
  const text = value.trim();
  if (text === '' || text === 'default' || /^\d+$/.test(text)) return undefined;
  return '숫자를 넣거나, 내 설정을 지우려면 default 를 넣으세요.';
}

/** The read-only document "적용 중인 정책 보기" opens. */
export function policyDocument(policy: PolicyResult): string {
  const width = Math.max(0, ...policy.adminRows.map((r) => r.label.length));
  const indent = ' '.repeat(width + 3);
  const rows = policy.adminRows.map(
    (r) => `${r.label.padEnd(width)} : ${r.value.split('\n').join(`\n${indent}`)}`,
  );
  return [
    '# 흑곰: 적용 중인 정책',
    '',
    '관리자 정책과 내 설정을 합친 결과입니다. 읽기 전용이며, 내 설정은 "흑곰: 내 설정"에서 바꿉니다.',
    '',
    `관리자 정책 파일 : ${policy.paths.admin}`,
    `내 설정 파일     : ${policy.paths.user}`,
    '',
    '## 관리자만 바꿀 수 있는 항목',
    '',
    ...rows,
    '',
    '## 전체 (blackbear policy show 와 같음)',
    '',
    policy.text,
    '',
  ].join('\n');
}

// ---- Skills, MCP servers and usage (stage 3) ----

export const SKILL_SOURCE_LABEL: Readonly<Record<string, string>> = {
  admin: '회사',
  user: '내',
  project: '프로젝트',
};

export type SkillAction =
  | { kind: 'skill'; skill: SkillEntry }
  | { kind: 'add' }
  | { kind: 'updateAll' }
  | { kind: 'separator' };

export interface SkillRow {
  label: string;
  description?: string;
  detail?: string;
  action: SkillAction;
}

/** The skills the model can read, then getting skills from an address. */
export function skillRows(skills: readonly SkillEntry[]): SkillRow[] {
  const rows: SkillRow[] = [
    {
      label:
        skills.length === 0
          ? '쓸 수 있는 스킬이 없습니다'
          : `스킬 ${skills.length}개 (요청에 맞으면 모델이 스스로 읽음)`,
      action: { kind: 'separator' },
    },
  ];
  for (const skill of skills) {
    rows.push({
      label: skill.name,
      description: `${SKILL_SOURCE_LABEL[skill.source] ?? skill.source}${skill.url ? ' · 주소에서 받음' : ''}`,
      detail: skill.description,
      action: { kind: 'skill', skill },
    });
  }
  rows.push(
    { label: '스킬 받기', action: { kind: 'separator' } },
    {
      label: '$(cloud-download) 주소에서 스킬 받기…',
      description: 'SKILL.md 또는 zip 주소',
      action: { kind: 'add' },
    },
  );
  if (skills.some((s) => s.url)) {
    rows.push({
      label: '$(sync) 주소에서 받은 스킬 모두 다시 받기',
      action: { kind: 'updateAll' },
    });
  }
  return rows;
}

/** The request "이 스킬로 요청하기" sends, as the terminal's /skill <이름> <요청>. */
export function skillPrompt(name: string, request: string): string {
  const text =
    request.trim() !== ''
      ? request.trim()
      : '이 스킬로 할 수 있는 일을 짧게 알려 주고 무엇을 할지 물어봐 주세요.';
  return `use_skill 도구로 "${name}" 스킬을 먼저 읽고 그 지시를 따라 다음 요청을 처리하세요.\n\n${text}`;
}

export type McpAction =
  { kind: 'server'; server: McpServer } | { kind: 'reconnectAll' } | { kind: 'separator' };

export interface McpRow {
  label: string;
  description?: string;
  detail?: string;
  action: McpAction;
}

/** MCP servers of the admin policy: connected ones with their tools, failed ones with why. */
export function mcpRows(servers: readonly McpServer[]): McpRow[] {
  if (servers.length === 0) {
    return [
      {
        label: 'MCP 서버가 없습니다 (관리자 정책 mcp.servers)',
        action: { kind: 'separator' },
      },
    ];
  }
  const rows: McpRow[] = [
    { label: `MCP 서버 ${servers.length}개 (관리자 정책)`, action: { kind: 'separator' } },
  ];
  for (const server of servers) {
    const extras = [server.prompts ? '프롬프트' : '', server.resources ? '자료' : '']
      .filter(Boolean)
      .join('·');
    rows.push({
      label: `${server.error ? '$(error)' : '$(pass)'} ${server.name}`,
      description: server.error
        ? `연결 안 됨: ${server.error}`
        : `${server.kind === 'stdio' ? '로컬 프로그램' : 'HTTP'} · 도구 ${server.tools.length}개${extras ? ` · ${extras}` : ''}`,
      detail: server.description ?? server.url,
      action: { kind: 'server', server },
    });
  }
  if (servers.some((s) => s.error)) {
    rows.push({ label: '$(refresh) 연결 안 된 서버 다시 연결', action: { kind: 'reconnectAll' } });
  }
  return rows;
}

/** The read-only document "사용 현황" opens (the terminal's /status). */
export function usageDocument(usage: UsageResult): string {
  const width = Math.max(0, ...usage.rows.map((r) => r.label.length));
  const indent = ' '.repeat(width + 3);
  return [
    '# 흑곰: 사용 현황',
    '',
    '터미널의 /status와 같은 내용입니다. 다시 열면 새로 읽습니다.',
    '',
    ...usage.rows.map(
      (r) => `${r.label.padEnd(width)} : ${r.value.split('\n').join(`\n${indent}`)}`,
    ),
    '',
  ].join('\n');
}
