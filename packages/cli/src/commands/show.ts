// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { ToolRegistry, builtinTools } from '@blackbear/core';
import { TOOL_REASON_TEXT, formatEndpoint } from '@blackbear/security';
import { ExitCode } from '../io.js';
import type { Runtime } from '../runtime.js';

const STATUS_TEXT = { loaded: '로드됨', absent: '없음', invalid: '유효하지 않음' } as const;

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

export function policyShow(runtime: Runtime, json: boolean): number {
  const { policy, admin, io } = runtime;
  const registry = new ToolRegistry(builtinTools());
  const tools = registry.list().map((tool) => {
    const decision = registry.check(tool, policy);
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
  const lines = [
    '우선순위: 내장 잠금 > 관리자 정책 > 사용자 설정(축소만 가능) > 기본 거부',
    '',
    `관리자 정책: ${src.admin.path} (${STATUS_TEXT[src.admin.status]}${src.admin.override ? ', 개발용 BLACKBEAR_ADMIN_POLICY 경로' : ''})`,
    ...admin.issues.map((i) => `  ! ${i.path}: ${i.message}`),
    `사용자 설정: ${src.user.path} (${STATUS_TEXT[src.user.status]})`,
    '',
    '[네트워크]',
    `  허용 엔드포인트: ${policy.network.allowedEndpoints.length === 0 ? '(없음 - 모든 엔드포인트 거부)' : ''}`,
    ...policy.network.allowedEndpoints.map((e) => `    - ${formatEndpoint(e)}`),
    `  차단 호스트: ${policy.network.deniedHosts.join(', ') || '(없음)'}`,
    `  https 강제: ${policy.network.requireTls ? '예' : '아니오'}`,
    '  ※ 애플리케이션 수준 검사입니다. OS·네트워크 수준 차단을 대신하지 않습니다.',
    '',
    '[모델]',
    `  허용 모델: ${policy.models.allowed === null ? '(제한 없음 - 허용 엔드포인트의 모든 모델)' : policy.models.allowed.join(', ') || '(없음)'}`,
    '',
    '[도구]',
    ...tools.map(
      (t) =>
        `  ${t.allowed ? '허용' : '거부'}  ${t.name} [${t.capabilities.join(', ')}]${t.reason ? ` - ${TOOL_REASON_TEXT[t.reason]}` : ''}`,
    ),
    '',
    '[실행 잠금 - Phase 1에서 변경 불가]',
    `  셸 실행: ${policy.execution.shell === 'disabled' ? '비활성화' : policy.execution.shell}`,
    `  비신뢰 도구: ${policy.execution.untrustedTools === 'disabled' ? '비활성화' : policy.execution.untrustedTools}`,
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
