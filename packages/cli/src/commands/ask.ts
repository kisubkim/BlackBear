// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { formatError } from '@blackbear/shared';
import { APPROVAL_DENY_TEXT, TOOL_REASON_TEXT } from '@blackbear/policy';
import type { ToolDeniedReason } from '@blackbear/core';
import { ExitCode, exitCodeFor } from '../io.js';
import { createProvider, createTelemetry } from '@blackbear/engine';
import type { Runtime, RuntimeDeps } from '@blackbear/engine';
import { createSession } from '@blackbear/engine';
import type { SessionOptions } from '@blackbear/engine';

export function deniedText(reason: ToolDeniedReason): string {
  switch (reason) {
    case 'unknown_tool':
      return '알 수 없는 도구';
    case 'approval_policy':
      return APPROVAL_DENY_TEXT.policy;
    case 'approval_user':
      return APPROVAL_DENY_TEXT.user;
    case 'approval_non_interactive':
      return APPROVAL_DENY_TEXT.non_interactive;
    case 'web_off':
      return '웹 검색이 꺼져 있습니다(/search on)';
    case 'ask_unavailable':
      return '이 실행에서는 사용자에게 물을 수 없습니다';
    default:
      return TOOL_REASON_TEXT[reason];
  }
}

/**
 * One-shot, non-interactive turn: answer on stdout, tool events and errors on
 * stderr. Nobody can answer approval questions here, so calls that need
 * approval are refused.
 */
export async function ask(
  runtime: Runtime,
  prompt: string,
  signal: AbortSignal,
  deps: RuntimeDeps = {},
  sessionOptions: SessionOptions = {},
): Promise<number> {
  const { io } = runtime;
  const telemetry = createTelemetry(runtime, deps);
  const session = await createSession(runtime, createProvider(runtime, deps), {
    ...sessionOptions,
    telemetry,
  });
  if (session.recorder) {
    session.recorder.onError = (e) =>
      io.stderr.write(`[세션] 저장 실패: [${e.code}] ${e.message}\n`);
  }
  const { events } = session;

  events.on('assistant_delta', (e) => io.stdout.write(e.delta));
  events.on('assistant_message', (e) => {
    if (e.text !== '' && !e.text.endsWith('\n')) io.stdout.write('\n');
  });
  events.on('context_trimmed', (e) =>
    io.stderr.write(`[컨텍스트] 오래된 메시지 ${e.droppedMessages}개 제외\n`),
  );
  events.on('tool_call', (e) =>
    io.stderr.write(`[도구] ${e.toolName}${e.summary ? ` ${e.summary}` : ''} 실행\n`),
  );
  events.on('tool_result', (e) => {
    const failure = e.ok ? '' : `: ${e.detail}`;
    const masked = e.masked > 0 ? ` · 비밀값 ${e.masked}개 가림` : '';
    io.stderr.write(
      `[도구] ${e.toolName} ${e.ok ? '완료' : '실패'} (${e.summary}${failure}${masked})\n`,
    );
  });
  events.on('file_changed', (e) =>
    io.stderr.write(
      `[파일] ${e.preview.path} ${e.preview.created ? '생성' : '수정'} (+${e.preview.added} -${e.preview.removed})${e.by === 'auto' ? ' · 자동 적용' : ''}\n`,
    ),
  );
  events.on('tool_denied', (e) =>
    io.stderr.write(`[도구] ${e.toolName} 거부: ${deniedText(e.reason)}\n`),
  );
  // Sub-agents (ADR 0024): one line when each starts and ends, not every step.
  const titles = new Map<string, string>();
  events.on('subagent_start', (e) => {
    titles.set(`${e.callId}:${e.index}`, e.title);
    io.stderr.write(`[하위 작업 ${e.index + 1}/${e.total}] ${e.title} 시작\n`);
  });
  events.on('subagent_end', (e) =>
    io.stderr.write(
      `[하위 작업 ${e.index + 1}] ${titles.get(`${e.callId}:${e.index}`) ?? ''} ${e.status === 'completed' ? '완료' : `멈춤(${e.status})`} · 모델 호출 ${e.iterations}회\n`,
    ),
  );

  const result = await session.agent.runTurn(prompt, signal).finally(() => session.close());
  await telemetry.shutdown();
  const savedId = session.recorder?.currentId;
  if (savedId) io.stderr.write(`[세션] ${savedId} (이어가기: blackbear --resume ${savedId})\n`);
  if (result.status === 'completed') return ExitCode.Ok;
  if (result.error) {
    if (result.text !== '') io.stdout.write('\n');
    io.stderr.write(`${formatError(result.error)}\n`);
    return exitCodeFor(result.error);
  }
  return ExitCode.Failure;
}
