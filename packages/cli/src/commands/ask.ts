// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { formatError } from '@blackbear/shared';
import { TOOL_REASON_TEXT } from '@blackbear/policy';
import { ExitCode, exitCodeFor } from '../io.js';
import { createProvider } from '../runtime.js';
import type { Runtime, RuntimeDeps } from '../runtime.js';
import { createSession } from '../session.js';
import type { SessionOptions } from '../session.js';

/** One-shot, non-interactive turn: answer on stdout, tool events and errors on stderr. */
export async function ask(
  runtime: Runtime,
  prompt: string,
  signal: AbortSignal,
  deps: RuntimeDeps = {},
  sessionOptions: SessionOptions = {},
): Promise<number> {
  const { io } = runtime;
  const session = await createSession(runtime, createProvider(runtime, deps), sessionOptions);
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
  events.on('tool_call', (e) => io.stderr.write(`[도구] ${e.toolName} 실행\n`));
  events.on('tool_result', (e) =>
    io.stderr.write(`[도구] ${e.toolName} ${e.ok ? '완료' : '실패'} (${e.summary})\n`),
  );
  events.on('tool_denied', (e) =>
    io.stderr.write(
      `[도구] ${e.toolName} 거부: ${e.reason === 'unknown_tool' ? '알 수 없는 도구' : TOOL_REASON_TEXT[e.reason]}\n`,
    ),
  );

  const result = await session.agent.runTurn(prompt, signal).finally(() => session.close());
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
