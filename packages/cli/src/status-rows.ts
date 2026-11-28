// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { MODE_LABEL, formatEndpoint } from '@blackbear/policy';
import { searchServiceLabel } from '@blackbear/tools';
import type { Runtime, Session } from '@blackbear/engine';
import type { TableRow } from '@blackbear/tui';
import { updateContext } from './commands/update.js';
import { signatureText, trustText } from './policy-text.js';
import { performanceText, telemetryText } from './telemetry-text.js';
import { knownUpdate, readUpdateState } from './update.js';

/**
 * `/status` rows (the terminal) and the editor's "사용 현황" (ADR 0042 stage 3):
 * read fresh each time so model and mode changes show up.
 */

/** "3.2K자" for a project file's size. */
function chars(n: number): string {
  return n < 1000 ? `${n}자` : `${(n / 1000).toFixed(1)}K자`;
}

/** Rows for /status; read fresh each time so model/mode changes show up. */
/** `/status` update row: the admin's setting and what the last check found (ADR 0015). */
function updateStatusText(runtime: Runtime): string {
  const ctx = updateContext(runtime);
  if (ctx.policy.mode === 'off') return '확인하지 않음 (관리자 정책)';
  const state = readUpdateState(ctx.home);
  const found = knownUpdate(ctx);
  const last = state.lastCheck ? new Date(state.lastCheck).toLocaleString('ko-KR') : '아직 없음';
  const failed = state.lastError ? `\n마지막 실패: ${state.lastError}` : '';
  return `${ctx.policy.mode === 'auto' ? '자동 설치' : '알림'} · ${ctx.policy.keys.length > 0 ? '서명 필요' : '체크섬만'}\n${found ? `새 버전 ${found}` : `최신 (${ctx.current})`} · 마지막 확인 ${last}${failed}`;
}

export function statusRows(runtime: Runtime, session: Session): TableRow[] {
  const { policy } = runtime;
  const agent = session.agent;
  const admin = policy.sources.admin;
  const endpoints = policy.network.allowedEndpoints.map(formatEndpoint);
  const ctx = agent.contextUsage();
  const percent = ctx.limit > 0 ? Math.round((ctx.used / ctx.limit) * 100) : 0;
  const context =
    (ctx.unit === 'tokens'
      ? `약 ${ctx.used.toLocaleString()} / ${ctx.limit.toLocaleString()} 토큰 (${percent}%, 서버 보고로 보정한 추정)`
      : `${ctx.used.toLocaleString()} / ${ctx.limit.toLocaleString()} 자 (${percent}%, provider.contextTokens를 설정하면 토큰 기준)`) +
    (ctx.droppedMessages > 0
      ? `\n오래된 메시지 ${ctx.droppedMessages}개는 다음 요청에서 제외됨`
      : '');
  const project = agent.projectFiles;
  const projectFiles = [
    project.instructions
      ? `${project.instructions.path} (${chars(project.instructions.chars)}${project.instructions.truncated ? ', 앞부분만 읽음' : ''})`
      : `BLACKBEAR.md 없음 - /init 으로 만들기`,
    project.status
      ? `${project.status.path} (${project.status.modifiedAt.toLocaleString()} 갱신)`
      : '작업 상태 없음 - /save 로 남기기',
    ...(project.sessionCount > 0
      ? [`세션 기록 ${project.sessionCount}개 (.blackbear/sessions)`]
      : []),
  ].join('\n');
  return [
    { label: '모델', value: agent.model },
    { label: '모드', value: `${MODE_LABEL[agent.mode]} · ${agent.describeMode(agent.mode)}` },
    {
      label: '서버',
      value: `${agent.llm.label}${runtime.config.provider.connection ? ` (연결: ${runtime.config.provider.connection})` : ''}`,
    },
    {
      label: '모델 호출 한도',
      // Which setting the limit comes from, so it can be raised in the right place.
      value:
        agent.maxIterations === null
          ? '제한 없음 (같은 동작 반복·연속 실패만 확인)'
          : `${agent.maxIterations}회 (${agent.iterationLimit().by})`,
    },
    { label: 'context', value: context },
    { label: '도구', value: agent.profile.tools.join(', ') || '없음' },
    {
      label: '명령 실행',
      value: agent.exec ? `${agent.exec.label} (${agent.exec.level})` : '꺼짐',
    },
    { label: '프로젝트 파일', value: projectFiles },
    {
      label: '웹 검색',
      value:
        agent.webSearch === 'unavailable'
          ? '관리자 정책에 없음 (web.search)'
          : `${agent.webSearch === 'on' ? '켜짐' : '꺼짐 - /search on'} · ${policy.web.search ? [policy.web.search, ...policy.web.search.fallbacks].map(searchServiceLabel).join(' → ') : ''}${policy.web.fetch.enabled ? ' · 페이지 열기 가능' : ''}`,
    },
    { label: '허용 엔드포인트', value: endpoints.length === 0 ? '없음' : endpoints.join('\n') },
    {
      label: '관리자 정책',
      value: `${admin.status === 'loaded' ? (admin.personal ? '개인 모드(사용자가 정한 정책)' : '적용') : admin.status === 'absent' ? '없음(기본 거부)' : '무효(기본 거부)'}${admin.override ? ' · 개발용 경로' : ''}\n${trustText(runtime.admin).split('\n')[0] ?? ''}\n${signatureText(runtime.admin).text}`,
    },
    {
      label: '세션',
      value: session.recorder
        ? `${session.recorder.currentId ?? '새 대화'} · 보존 ${policy.session.retentionDays}일`
        : '저장 안 함',
    },
    { label: '성능', value: performanceText(session.telemetry.summary()) },
    { label: '텔레메트리', value: telemetryText(policy) },
    { label: '업데이트', value: updateStatusText(runtime) },
    { label: '로그', value: `${runtime.logFile}\n보존 ${policy.logging.retentionDays}일` },
  ];
}
