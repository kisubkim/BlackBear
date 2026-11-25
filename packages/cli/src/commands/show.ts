// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { signatureText, trustText } from '../policy-text.js';
import { searchServiceLabel } from '@blackbear/tools';
import {
  ADMIN_SCHEMA_VERSION,
  AGENT_MODES,
  APPROVAL_CATEGORIES,
  ISOLATION_LABEL,
  ISOLATION_LEVEL,
  MODE_LABEL,
  TOOL_REASON_TEXT,
  UserConfigSchema,
  describeIssues,
  describeMode,
  formatEndpoint,
  loadAdminPolicy,
  policyRisks,
  resolvePolicy,
} from '@blackbear/policy';
import type { EffectivePolicy, ModelProfile, ToolCategory } from '@blackbear/policy';
import { ExitCode } from '../io.js';
import { adminRows, configSettings } from '../config-port.js';
import type { Runtime } from '@blackbear/engine';
import { DEFAULT_SYSTEM_PROMPT } from '@blackbear/engine';
import { withCompanyPrompt } from '@blackbear/core';
import { ToolRegistry, builtinTools } from '@blackbear/tools';

const STATUS_TEXT = { loaded: '로드됨', absent: '없음', invalid: '유효하지 않음' } as const;

/** Meaning of an admin rule (`modes.approval`): "allow" leaves it to the mode. */
const RULE_TEXT = { allow: '모드대로', ask: '항상 승인', deny: '금지' } as const;

const CATEGORY_TEXT: Record<(typeof APPROVAL_CATEGORIES)[number], string> = {
  read: '읽기',
  write: '파일 쓰기',
  commit: '커밋',
  execute: '명령 실행',
  network: '웹 검색',
};

/** Categories of the built-in tools the admin policy allows (any model, any mode). */
function allowedCategories(policy: EffectivePolicy): Set<ToolCategory> {
  const registry = new ToolRegistry(builtinTools());
  return new Set(
    registry
      .list()
      .filter((tool) => registry.check(tool, policy, adminOnlyScope(policy)).allowed)
      .map((tool) => tool.category),
  );
}

/**
 * What every mode does under the policy (ADR 0007): the admin rules, then one
 * line per mode with what runs on its own, what asks and what is refused.
 */
export function modeLines(policy: EffectivePolicy): string[] {
  const available = allowedCategories(policy);
  const rules = APPROVAL_CATEGORIES.map(
    (c) => `${CATEGORY_TEXT[c]} ${RULE_TEXT[policy.approval[c] ?? 'ask']}`,
  );
  return [
    `  범주별 규칙(modes.approval): ${rules.join(' · ')}`,
    ...AGENT_MODES.map((m) =>
      policy.modes.includes(m)
        ? `  허용  ${MODE_LABEL[m]} - ${describeMode(m, policy.approval, available)}`
        : `  거부  ${MODE_LABEL[m]} - 관리자 정책이 허용하지 않음(modes.allowed)`,
    ),
    '  ※ 모델 프로필의 최대 모드(maxMode)가 낮으면 그 모델에서는 더 좁아집니다. 비대화형 실행(ask 명령)은 "승인"을 거부로 처리합니다.',
  ];
}

/** Web search as the admin policy sets it (ADR 0009). */
export function webLines(policy: EffectivePolicy): string[] {
  const { search, fetch } = policy.web;
  if (!search) return ['  웹 검색: 없음 (관리자 정책 web.search)'];
  return [
    `  검색 서비스: ${[search, ...search.fallbacks].map((s) => `${searchServiceLabel(s)}${s.provider === 'searxng' ? (s.engines.length > 0 ? ` (엔진 ${s.engines.join(', ')})` : ' (엔진 서버 기본값)') : ` (키 ${s.apiKeyEnv ?? ''})`}`).join(' → ')} · 결과 ${search.maxResults}개`,
    `  페이지 열기: ${fetch.enabled ? `검색 결과·사용자 메시지의 주소만, 사내망 주소 제외, ${Math.round(fetch.maxBytes / 1000)}KB까지${fetch.deny.length > 0 ? `, 차단 ${fetch.deny.join(', ')}` : ''}` : '꺼짐'}`,
    `  승인 규칙: ${RULE_TEXT[policy.approval.network ?? 'ask']} (모드대로 = 사용자가 /search on 하면 묻지 않음)`,
    '  ※ 사용자가 세션마다 /search on 으로 켜야 동작합니다. 검색어는 외부 검색 서버로 전송됩니다.',
  ];
}

/** Local logs and telemetry export (ADR 0011). */
export function observabilityLines(policy: EffectivePolicy): string[] {
  const otlp = policy.telemetry.otlp;
  return [
    `  로그 보존: ${policy.logging.retentionDays}일 (관리자 상한 ${policy.logging.maxRetentionDays}일) · 파일당 최대 ${Math.round(policy.logging.maxFileBytes / 1024 / 1024)}MB`,
    otlp
      ? `  OTLP 수집기: ${otlp.endpoint} · ${Math.round(otlp.intervalMs / 1000)}초마다 · 시간 제한 ${otlp.timeoutMs}ms${Object.keys(otlp.headersEnv).length > 0 ? ` · 헤더 ${Object.keys(otlp.headersEnv).join(', ')}(환경 변수)` : ''}`
      : '  OTLP 수집기: 없음 - 추적·지표는 PC 밖으로 나가지 않음 (/status 에서만 보임)',
    '  ※ 보내는 것은 허용 목록의 속성(모델·도구 이름, 상태, 수, 시간)뿐이며 질문·코드·도구 결과는 보내지 않습니다.',
  ];
}

/** Update checks (ADR 0015): where from, how trusted, how often. */
export function updateLines(policy: EffectivePolicy): string[] {
  const u = policy.updates;
  if (u.mode === 'off' || u.source === null) {
    return ['  업데이트 확인: 꺼짐 - 흑곰이 새 버전을 찾으러 접속하지 않음'];
  }
  const mode = u.mode === 'auto' ? '자동 설치(끝낼 때)' : '알림 + blackbear update';
  return [
    `  업데이트 확인: ${mode} · 미러 ${u.source} · ${u.checkIntervalHours}시간마다${u.notify ? '' : ' · 알림 끔(사용자 설정)'}`,
    u.keys.length > 0
      ? `  릴리스 서명: 필요 (키 ${u.keys.map((k) => k.kid).join(', ')})`
      : '  릴리스 서명: 없음 - 미러의 체크섬만 확인 (미러 서버 자체의 변조는 막지 못함)',
    `  버전 고정: ${u.version ?? '없음 (미러의 최신 버전)'}`,
  ];
}

/** Combinations without any boundary (ADR 0021 §5); empty when there are none. */
export function riskLines(policy: EffectivePolicy): string[] {
  const risks = policyRisks(policy);
  if (risks.length === 0) return [];
  return ['', '[경고 - 위험한 조합]', ...risks.map((r) => `  ! ${r.text}`)];
}

/** Command execution as resolved for this PC (admin ceiling, user choices). */
export function executionLines(policy: EffectivePolicy): string[] {
  const e = policy.execution;
  if (e.shell !== 'enabled') return ['  명령 실행: 꺼짐 (관리자 정책 execution.shell)'];
  const where =
    e.isolation === null
      ? '쓸 수 있는 실행 위치 없음'
      : `${ISOLATION_LABEL[e.isolation]} (${ISOLATION_LEVEL[e.isolation]})`;
  const net =
    e.isolation === 'none'
      ? '제한 없음(격리 없음에서는 걸러낼 수 없음)'
      : e.network.mode === 'deny-all'
        ? '차단'
        : `허용 목록 - ${e.network.allow.map((r) => `${r.host}:${r.ports.join('/')}`).join(', ') || '(없음)'}${e.network.hostPorts.length > 0 ? `, 이 PC 포트 ${e.network.hostPorts.join(', ')}` : ''} · 목록 밖 주소: ${e.network.unlisted === 'ask' ? '주소마다 묻기(답할 사람이 없으면 거부)' : '묻지 않고 거부'}`;
  return [
    `  명령 실행: 켜짐 · 실행 위치 ${where}`,
    `  고를 수 있는 위치: ${e.isolations.map((i) => ISOLATION_LABEL[i]).join(', ') || '(없음)'}`,
    `  쓰기 허용: ${e.sandbox.writable.join(', ') || '(없음)'} · .git 쓰기 ${e.sandbox.gitWritable ? '허용' : '읽기 전용'} · 홈 폴더 ${e.sandbox.showHome ? '보임' : '숨김'}`,
    `  네트워크: ${net}`,
    `  승인 규칙: ${RULE_TEXT[policy.approval.execute ?? 'ask']} (모드대로 = 자동 모드에서만 승인 없이 실행)`,
  ];
}

/**
 * `blackbear config check <file>`: checks a user settings file without using
 * it. The values are never printed (a file may hold names of secrets).
 */
export function configCheck(runtime: Runtime, file: string): number {
  const { io } = runtime;
  const path = resolve(io.cwd, file);
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));
  } catch (err) {
    const missing = (err as NodeJS.ErrnoException).code === 'ENOENT';
    io.stderr.write(`${path}: ${missing ? '파일이 없습니다' : 'JSON이 아닙니다'}\n`);
    return ExitCode.Failure;
  }
  const parsed = UserConfigSchema.safeParse(raw);
  if (!parsed.success) {
    io.stderr.write(
      [
        `${path}: 유효하지 않습니다`,
        ...describeIssues(parsed.error).map((i) => `  ! ${i.path}: ${i.message}`),
        '',
      ].join('\n'),
    );
    return ExitCode.Failure;
  }
  const c = parsed.data;
  const names = Object.keys(c.connections);
  io.stdout.write(
    [
      `${path}: 유효함`,
      `  사용할 서버: ${
        c.provider.baseUrl ??
        (runtime.policy.defaultProvider
          ? `(없음 - 관리자 정책의 기본 서버 ${runtime.policy.defaultProvider.baseUrl})`
          : '(없음 - 관리자 정책의 defaults.provider, 또는 처음 실행할 때 /server add)')
      }${c.provider.model ? ` · 모델 ${c.provider.model}` : ''}`,
      `  저장된 연결: ${names.length > 0 ? names.join(', ') : '(없음)'}`,
      `  시작 모드: ${MODE_LABEL[c.agent.mode]}`,
      '  관리자 정책보다 넓은 값은 PC에서 적용되지 않습니다(blackbear doctor, /status 로 확인).',
      '',
    ].join('\n'),
  );
  return ExitCode.Ok;
}

export function configShow(runtime: Runtime, json: boolean): number {
  const { config, user, io } = runtime;
  const apiKeyEnv = config.provider.apiKeyEnv;
  const apiKeySet = apiKeyEnv ? Boolean(io.env[apiKeyEnv]) : null;
  if (json) {
    io.stdout.write(
      `${JSON.stringify({ path: user.source.path, status: user.source.status, apiKeySet, config }, null, 2)}\n`,
    );
    return ExitCode.Ok;
  }
  const lines = [
    `사용자 설정: ${user.source.path} (${STATUS_TEXT[user.source.status]}${user.source.status === 'absent' ? ', 기본값 사용' : ''})`,
    `로그 파일:   ${runtime.logFile}`,
    '',
    '[내 설정 - 관리자 정책보다 좁게만 정할 수 있음, 대화 화면의 /config 로 바꿈]',
    ...configSettings(runtime).flatMap((s) => [
      `  ${s.label} (${s.key}): 적용 ${s.effective}`,
      `    내 설정 ${s.mine} · 관리자 ${s.admin}`,
    ]),
    '',
    '[관리자 정책 - 자세히는 blackbear policy show]',
    ...adminRows(runtime).map((r) => `  ${r.label}: ${r.value.split('\n').join(', ')}`),
    '',
    '[설정 파일 내용]',
    JSON.stringify(config, null, 2),
  ];
  if (apiKeyEnv)
    lines.push('', `API 키 환경 변수 ${apiKeyEnv}: ${apiKeySet ? '설정됨' : '설정되지 않음'}`);
  io.stdout.write(`${lines.join('\n')}\n`);
  return ExitCode.Ok;
}

/** Background tasks (/task, ADR 0025) in one line. */
export function taskText(policy: EffectivePolicy): string {
  const n = policy.agent.tasks.maxParallel;
  return n === 0
    ? '백그라운드 작업(/task): 쓰지 않음 (agent.tasks.maxParallel 0)'
    : `백그라운드 작업(/task): 최대 ${n}개 동시`;
}

/** The company system prompt (ADR 0030) in one line. */
export function promptText(policy: EffectivePolicy): string {
  const p = policy.agent.systemPrompt;
  return p
    ? `회사 시스템 프롬프트: ${p.length}자 · ${p.split('\n')[0]?.slice(0, 40) ?? ''}… (전체: blackbear policy prompt)`
    : '회사 시스템 프롬프트: 없음 (흑곰 기본만, agent.systemPrompt)';
}

/** MCP servers (ADR 0035) in one line. */
export function mcpText(policy: EffectivePolicy): string {
  const servers = policy.mcp.servers;
  return servers.length === 0
    ? 'MCP 서버: 없음 (관리자 정책 mcp.servers)'
    : `MCP 서버: ${servers.map((s) => `${s.name}(${s.category})`).join(', ')} (/mcp 로 도구 목록)`;
}

/** Skill folders (ADR 0029) in one line. */
export function skillText(policy: EffectivePolicy): string {
  const LABEL: Record<string, string> = { admin: '회사', user: '내', project: '프로젝트' };
  const sources = policy.skills.sources.map((s) => LABEL[s] ?? s);
  return sources.length === 0
    ? '스킬: 쓰지 않음 (관리자 정책 skills.sources)'
    : `스킬: ${sources.join('·')} 스킬 폴더를 읽음 (/skill 로 목록)`;
}

/** Sub-agents (delegate_tasks, ADR 0024) in one line. */
export function subagentText(policy: EffectivePolicy): string {
  if (!policy.tools.allowed.includes('delegate_tasks')) {
    return '하위 에이전트: 쓰지 않음 (관리자 정책 tools.allowed에 delegate_tasks 없음)';
  }
  const s = policy.agent.subagents;
  // Writing sub-agents (ADR 0026) come with apply_changes: delegation plus a write tool.
  const kind = policy.tools.allowed.includes('apply_changes')
    ? '조사·수정(복사본에서 고치고 승인 후 합침)'
    : '조사만(쓰기 도구가 허용되지 않음)';
  return `하위 에이전트(${kind}): 최대 ${s.maxParallel}개 동시 · 한 번에 작업 ${s.maxTasks}개 · 작업당 모델 호출 ${s.maxIterations}회 · 모델 ${s.model ?? '대화와 같은 모델'}`;
}

function profileLine(id: string, p: ModelProfile): string {
  const name = id === '*' ? '* (그 밖의 모든 모델)' : id;
  return `  - ${name}: 최대 모드 ${MODE_LABEL[p.maxMode]}, 도구 [${p.tools.join(', ') || '없음'}], 모델 호출 한도 ${p.maxIterations ?? '제한 없음'}`;
}

/** Scope that only exercises locks and the admin allowlist (no profile or mode limits). */
function adminOnlyScope(policy: EffectivePolicy) {
  return {
    profile: { maxMode: 'auto' as const, tools: policy.tools.allowed, maxIterations: 1 },
    mode: 'auto' as const,
  };
}

function builtinToolDecisions(policy: EffectivePolicy) {
  const registry = new ToolRegistry(builtinTools());
  return registry.list().map((tool) => {
    const decision = registry.check(tool, policy, adminOnlyScope(policy));
    return {
      name: tool.spec.name,
      capabilities: tool.capabilities,
      allowed: decision.allowed,
      ...(decision.allowed ? {} : { reason: decision.reason }),
    };
  });
}

export function policyShow(runtime: Runtime, json: boolean): number {
  const { policy, admin, io } = runtime;
  if (json) {
    const tools = builtinToolDecisions(policy);
    const view = {
      ...policy,
      network: {
        ...policy.network,
        allowedEndpoints: policy.network.allowedEndpoints.map(formatEndpoint),
      },
      adminIssues: admin.issues,
      builtinTools: tools,
    };
    io.stdout.write(`${JSON.stringify(view, null, 2)}\n`);
    return ExitCode.Ok;
  }
  io.stdout.write(`${policyLines(runtime).join('\n')}\n`);
  return ExitCode.Ok;
}

/** The effective policy as text (`blackbear policy show`, `/config policy`). */
export function policyLines(runtime: Runtime): string[] {
  const { policy, admin } = runtime;
  const tools = builtinToolDecisions(policy);
  const src = policy.sources;
  const profiles = Object.entries(policy.models.profiles);
  const lines = [
    '우선순위: 내장 잠금 > 관리자 정책 > 모델 프로필 > 모드 > 사용자 설정(축소만 가능) > 기본 거부',
    '',
    `관리자 정책: ${src.admin.path} (${STATUS_TEXT[src.admin.status]}${src.admin.schemaVersion ? `, schemaVersion ${src.admin.schemaVersion}` : ''}${src.admin.override ? ', 개발용 BLACKBEAR_ADMIN_POLICY 경로' : ''})`,
    ...admin.issues.map((i) => `  ! ${i.path}: ${i.message}`),
    ...trustText(admin)
      .split('\n')
      .map((l, i) => (i === 0 ? `  위치 권한: ${l}` : `    ${l}`)),
    ...(admin.source.status === 'loaded' ? [`  서명: ${signatureText(admin).text}`] : []),
    `사용자 설정: ${src.user.path} (${STATUS_TEXT[src.user.status]})`,
    ...riskLines(policy),
    '',
    '[네트워크]',
    `  허용 엔드포인트: ${policy.network.allowedEndpoints.length === 0 ? '(없음 - 모든 엔드포인트 거부)' : ''}`,
    ...policy.network.allowedEndpoints.map((e) => `    - ${formatEndpoint(e)}`),
    `  차단 호스트: ${policy.network.deniedHosts.join(', ') || '(없음)'}`,
    `  https 강제: ${policy.network.requireTls ? '예' : '아니오'}`,
    // The admin's starting server (ADR 0027): used when the user config names none.
    `  기본 LLM 서버: ${
      policy.defaultProvider
        ? `${policy.defaultProvider.baseUrl} (${policy.defaultProvider.server}${policy.defaultProvider.model ? `, ${policy.defaultProvider.model}` : ''})`
        : '(없음 - 사용자 설정에서 지정)'
    }`,
    '  ※ 애플리케이션 수준 검사입니다. OS·네트워크 수준 차단을 대신하지 않습니다.',
    '',
    '[모델 보안 프로필]',
    ...(profiles.length === 0
      ? ['  (없음 - 모든 모델 사용 불가)']
      : profiles.map(([id, p]) => profileLine(id, p))),
    '',
    '[모드와 승인 - ADR 0007]',
    ...modeLines(policy),
    '',
    '[도구 - 관리자 허용 목록 기준, 실제 사용은 모델 프로필·모드에 따라 더 좁아짐]',
    ...tools.map(
      (t) =>
        `  ${t.allowed ? '허용' : '거부'}  ${t.name} [${t.capabilities.join(', ')}]${t.reason ? ` - ${TOOL_REASON_TEXT[t.reason]}` : ''}`,
    ),
    '',
    `[민감 파일 - 도구가 읽기·목록·검색·쓰기에서 제외 (애플리케이션 수준 L1)]`,
    `  내장 ${policy.files.builtinCount}개: ${policy.files.deny.slice(0, policy.files.builtinCount).join(' ')}`,
    `  추가 ${policy.files.deny.length - policy.files.builtinCount}개: ${policy.files.deny.slice(policy.files.builtinCount).join(' ') || '(없음)'}`,
    '  ※ 경로 이름 기준 검사입니다(심볼릭 링크는 실제 경로도 검사). 하드 링크·복사본은 막지 못합니다.',
    '',
    '[웹 검색 - ADR 0009]',
    ...webLines(policy),
    '',
    '[명령 실행 - ADR 0006]',
    ...executionLines(policy),
    `  비신뢰 도구: ${policy.execution.untrustedTools === 'disabled' ? '비활성화' : policy.execution.untrustedTools}`,
    '',
    '[세션]',
    `  로컬 저장: ${policy.session.persistence ? '사용' : '사용 안 함'}`,
    `  보존 기간: ${policy.session.retentionDays}일 (관리자 상한 ${policy.session.maxRetentionDays}일)`,
    '',
    '[로그·텔레메트리 - ADR 0011]',
    ...observabilityLines(policy),
    '',
    '[업데이트 - ADR 0015]',
    ...updateLines(policy),
    '',
    '[에이전트]',
    `  모델 호출 한도(한 요청): ${policy.agent.maxIterations ?? '제한 없음(같은 동작 반복·연속 실패만 확인)'} (관리자 정책 ${policy.agent.adminMaxIterations ?? '없음'}${policy.agent.userMaxIterations === undefined ? '' : `, 사용자 설정 ${policy.agent.userMaxIterations}`})`,
    `  한도에 닿으면: ${policy.agent.askToContinue ? '대화형 실행에서 계속할지 물음' : '멈춤'}`,
    `  ${subagentText(policy)}`,
    `  ${taskText(policy)}`,
    `  ${skillText(policy)}`,
    `  ${mcpText(policy)}`,
    `  ${promptText(policy)}`,
  ];
  if (policy.notes.length > 0) {
    lines.push('', '[참고]', ...policy.notes.map((n) => `  - ${n.kind}: ${n.detail}`));
  }
  return lines;
}

/**
 * `blackbear policy check <file>`: validates an admin policy file of any
 * version without installing it, shows what each mode would do, and gives
 * older versions in the current format (`--json`: that JSON only, to save).
 */
export function policyCheck(runtime: Runtime, file: string, json: boolean): number {
  const { io } = runtime;
  const path = resolve(io.cwd, file);
  const load = loadAdminPolicy({ systemPath: path, env: {} });
  if (load.policy === null) {
    const reason = load.source.status === 'absent' ? '파일이 없습니다' : '유효하지 않습니다';
    io.stderr.write(
      [`${path}: ${reason}`, ...load.issues.map((i) => `  ! ${i.path}: ${i.message}`), ''].join(
        '\n',
      ),
    );
    return ExitCode.Failure;
  }
  if (json) {
    io.stdout.write(`${JSON.stringify(load.policy, null, 2)}\n`);
    return ExitCode.Ok;
  }
  const version = load.source.schemaVersion ?? ADMIN_SCHEMA_VERSION;
  const policy = resolvePolicy({
    admin: { source: load.source, policy: load.policy },
    user: {
      source: { status: 'absent', path: '(사용자 설정 없이 검사)' },
      config: UserConfigSchema.parse({}),
    },
  });
  const lines = [
    `${path}: 유효함 (schemaVersion ${version})`,
    ...riskLines(policy),
    '',
    '[모드와 승인]',
    ...modeLines(policy),
    '',
    '[명령 실행]',
    ...executionLines(policy),
    '',
    '[웹 검색]',
    ...webLines(policy),
    '',
    '[하위 에이전트·백그라운드 작업]',
    `  ${subagentText(policy)}`,
    `  ${taskText(policy)}`,
    `  ${skillText(policy)}`,
    `  ${mcpText(policy)}`,
    `  ${promptText(policy)}`,
    '',
    '[로그·텔레메트리]',
    ...observabilityLines(policy),
    '',
    '[업데이트]',
    ...updateLines(policy),
  ];
  const notes = policy.notes.filter((n) => n.kind !== 'admin_converted');
  if (notes.length > 0) lines.push('', '[참고]', ...notes.map((n) => `  - ${n.kind}: ${n.detail}`));
  if (version < ADMIN_SCHEMA_VERSION) {
    lines.push(
      '',
      `[schemaVersion ${ADMIN_SCHEMA_VERSION} 형식 - 같은 의미]`,
      `  이 파일은 예전 형식이라 읽을 때 변환합니다. 새 형식으로 저장하려면: blackbear policy check ${file} --json > 새파일.json`,
    );
  }
  io.stdout.write(`${lines.join('\n')}\n`);
  return ExitCode.Ok;
}

/**
 * `blackbear policy prompt [file]` (ADR 0030): the system prompt the model
 * gets, Blackbear's own and the company's (from the given policy file, or the
 * policy in use). The operations console shows it with --json.
 */
export function policyPrompt(runtime: Runtime, file: string | undefined, json: boolean): number {
  const { io } = runtime;
  let company: string | null = runtime.policy.agent.systemPrompt;
  if (file !== undefined) {
    const load = loadAdminPolicy({ systemPath: resolve(io.cwd, file), env: {} });
    if (load.policy === null) {
      io.stderr.write(`${resolve(io.cwd, file)}: 정책을 읽지 못했습니다\n`);
      return ExitCode.Failure;
    }
    company = load.policy.agent.systemPrompt?.trim() ? load.policy.agent.systemPrompt.trim() : null;
  }
  const full = withCompanyPrompt(DEFAULT_SYSTEM_PROMPT, company);
  if (json) {
    io.stdout.write(
      `${JSON.stringify({ builtin: DEFAULT_SYSTEM_PROMPT, company, full }, null, 2)}\n`,
    );
    return ExitCode.Ok;
  }
  io.stdout.write(
    [
      '[흑곰 기본 시스템 프롬프트] (흑곰 버전마다 정해짐, 바꿀 수 없음)',
      DEFAULT_SYSTEM_PROMPT,
      '',
      '[회사 지침] (관리자 정책 agent.systemPrompt)',
      company ?? '(없음)',
      '',
      `모델에 가는 시스템 프롬프트: ${full.length}자 (그 뒤에 프로젝트 지침 BLACKBEAR.md와 스킬 목록이 붙음)`,
      '',
    ].join('\n'),
  );
  return ExitCode.Ok;
}
