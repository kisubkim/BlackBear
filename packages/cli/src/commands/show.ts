// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import {
  ISOLATION_LABEL,
  ISOLATION_LEVEL,
  APPROVAL_MODE_LABEL,
  IMPLEMENTED_MODES,
  MODE_LABEL,
  TOOL_REASON_TEXT,
  formatEndpoint,
} from '@blackbear/policy';
import type { EffectivePolicy, ModelProfile } from '@blackbear/policy';
import { ExitCode } from '../io.js';
import type { Runtime } from '../runtime.js';
import { ToolRegistry, builtinTools } from '@blackbear/tools';

const STATUS_TEXT = { loaded: '로드됨', absent: '없음', invalid: '유효하지 않음' } as const;

const APPROVAL_RULE_TEXT = {
  allow: '바로 실행',
  ask: '매번 사용자 승인',
  deny: '실행하지 않음',
} as const;

/** For writes, "allow" only lets an automatic approval mode skip the question. */
const WRITE_RULE_TEXT = {
  allow: '진행 방식이 편집 자동·자동이면 바로 적용, 수동이면 승인',
  ask: '매번 사용자 승인 (진행 방식과 관계없이)',
  deny: '쓰지 않음',
} as const;

/** For commits, "allow" only lets the "auto" approval mode skip the question. */
const COMMIT_RULE_TEXT = {
  allow: '진행 방식이 자동이면 바로 커밋, 그 밖에는 승인',
  ask: '매번 사용자 승인 (진행 방식과 관계없이)',
  deny: '커밋하지 않음',
} as const;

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
        : `허용 목록 - ${e.network.allow.map((r) => `${r.host}:${r.ports.join('/')}`).join(', ') || '(없음)'}${e.network.hostPorts.length > 0 ? `, 이 PC 포트 ${e.network.hostPorts.join(', ')}` : ''}`;
  return [
    `  명령 실행: 켜짐 · 실행 위치 ${where}`,
    `  고를 수 있는 위치: ${e.isolations.map((i) => ISOLATION_LABEL[i]).join(', ') || '(없음)'}`,
    `  쓰기 허용: ${e.sandbox.writable.join(', ') || '(없음)'} · .git 쓰기 ${e.sandbox.gitWritable ? '허용' : '읽기 전용'} · 홈 폴더 ${e.sandbox.showHome ? '보임' : '숨김'}`,
    `  네트워크: ${net}`,
    `  승인: ${APPROVAL_RULE_TEXT[policy.approval.execute ?? 'ask']} (allow면 진행 방식 자동에서 승인 없이 실행)`,
  ];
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
    JSON.stringify(config, null, 2),
  ];
  if (apiKeyEnv)
    lines.push('', `API 키 환경 변수 ${apiKeyEnv}: ${apiKeySet ? '설정됨' : '설정되지 않음'}`);
  io.stdout.write(`${lines.join('\n')}\n`);
  return ExitCode.Ok;
}

function profileLine(id: string, p: ModelProfile): string {
  const name = id === '*' ? '* (그 밖의 모든 모델)' : id;
  return `  - ${name}: 최대 모드 ${p.maxMode}, 도구 [${p.tools.join(', ') || '없음'}], 최대 반복 ${p.maxIterations}, 진행 방식 상한 ${APPROVAL_MODE_LABEL[p.maxApprovalMode]}`;
}

/** Scope that only exercises locks and the admin allowlist (no profile or mode limits). */
function adminOnlyScope(policy: EffectivePolicy) {
  return {
    profile: {
      maxMode: 'code' as const,
      tools: policy.tools.allowed,
      maxIterations: 1,
      maxApprovalMode: 'auto' as const,
    },
    mode: 'code' as const,
  };
}

export function policyShow(runtime: Runtime, json: boolean): number {
  const { policy, admin, io } = runtime;
  const registry = new ToolRegistry(builtinTools());
  const tools = registry.list().map((tool) => {
    const decision = registry.check(tool, policy, adminOnlyScope(policy));
    return {
      name: tool.spec.name,
      capabilities: tool.capabilities,
      allowed: decision.allowed,
      ...(decision.allowed ? {} : { reason: decision.reason }),
    };
  });

  if (json) {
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

  const src = policy.sources;
  const profiles = Object.entries(policy.models.profiles);
  const lines = [
    '우선순위: 내장 잠금 > 관리자 정책 > 모델 프로필 > 에이전트 모드 > 사용자 설정(축소만 가능) > 기본 거부',
    '',
    `관리자 정책: ${src.admin.path} (${STATUS_TEXT[src.admin.status]}${src.admin.schemaVersion ? `, schemaVersion ${src.admin.schemaVersion}` : ''}${src.admin.override ? ', 개발용 BLACKBEAR_ADMIN_POLICY 경로' : ''})`,
    ...admin.issues.map((i) => `  ! ${i.path}: ${i.message}`),
    `사용자 설정: ${src.user.path} (${STATUS_TEXT[src.user.status]})`,
    '',
    '[네트워크]',
    `  허용 엔드포인트: ${policy.network.allowedEndpoints.length === 0 ? '(없음 - 모든 엔드포인트 거부)' : ''}`,
    ...policy.network.allowedEndpoints.map((e) => `    - ${formatEndpoint(e)}`),
    `  차단 호스트: ${policy.network.deniedHosts.join(', ') || '(없음)'}`,
    `  https 강제: ${policy.network.requireTls ? '예' : '아니오'}`,
    '  ※ 애플리케이션 수준 검사입니다. OS·네트워크 수준 차단을 대신하지 않습니다.',
    '  도구(자식 프로세스) 트래픽: 모두 거부 - 프로세스를 띄우는 도구가 없어 해당 없음(OS 격리는 Phase 5)',
    '',
    '[모델 보안 프로필]',
    ...(profiles.length === 0
      ? ['  (없음 - 모든 모델 사용 불가)']
      : profiles.map(([id, p]) => profileLine(id, p))),
    '',
    '[에이전트 모드]',
    `  이 빌드에서 사용 가능: ${IMPLEMENTED_MODES.map((m) => MODE_LABEL[m]).join(', ')}`,
    '',
    '[도구 - 관리자 허용 목록 기준, 실제 사용은 모델 프로필·모드에 따라 더 좁아짐]',
    ...tools.map(
      (t) =>
        `  ${t.allowed ? '허용' : '거부'}  ${t.name} [${t.capabilities.join(', ')}]${t.reason ? ` - ${TOOL_REASON_TEXT[t.reason]}` : ''}`,
    ),
    '',
    '[승인 - 허용된 도구를 실행하기 전 (범주별 상한)]',
    `  읽기 도구: ${APPROVAL_RULE_TEXT[policy.approval.read ?? 'ask']}`,
    `  파일 쓰기: ${WRITE_RULE_TEXT[policy.approval.write ?? 'ask']}`,
    `  Git 커밋: ${COMMIT_RULE_TEXT[policy.approval.commit ?? 'ask']}`,
    `  고를 수 있는 진행 방식: ${policy.approvalModes.map((m) => APPROVAL_MODE_LABEL[m]).join(', ')}`,
    '  ※ 비대화형 실행(ask 명령)에서는 승인이 필요한 호출을 거부합니다.',
    '',
    `[민감 파일 - 도구가 읽기·목록·검색·쓰기에서 제외 (애플리케이션 수준 L1)]`,
    `  내장 ${policy.files.builtinCount}개: ${policy.files.deny.slice(0, policy.files.builtinCount).join(' ')}`,
    `  추가 ${policy.files.deny.length - policy.files.builtinCount}개: ${policy.files.deny.slice(policy.files.builtinCount).join(' ') || '(없음)'}`,
    '  ※ 경로 이름 기준 검사입니다(심볼릭 링크는 실제 경로도 검사). 하드 링크·복사본은 막지 못합니다.',
    '',
    '[명령 실행 - ADR 0006]',
    ...executionLines(policy),
    `  비신뢰 도구: ${policy.execution.untrustedTools === 'disabled' ? '비활성화' : policy.execution.untrustedTools}`,
    '',
    '[세션]',
    `  로컬 저장: ${policy.session.persistence ? '사용' : '사용 안 함'}`,
    `  보존 기간: ${policy.session.retentionDays}일 (관리자 상한 ${policy.session.maxRetentionDays}일)`,
    '',
    '[에이전트]',
    `  최대 반복 횟수: ${policy.agent.maxIterations}`,
  ];
  if (policy.notes.length > 0) {
    lines.push('', '[참고]', ...policy.notes.map((n) => `  - ${n.kind}: ${n.detail}`));
  }
  io.stdout.write(`${lines.join('\n')}\n`);
  return ExitCode.Ok;
}
