// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { PassThrough } from 'node:stream';
import { render } from 'ink';
import { MODE_LABEL, formatEndpoint } from '@blackbear/policy';
import { BlackbearError, ErrorCode } from '@blackbear/shared';
import { ExitCode, cliVersion } from './io.js';
import { createProvider } from './runtime.js';
import type { ProviderSetup, Runtime, RuntimeDeps } from './runtime.js';
import { createSession } from './session.js';
import type { Session, SessionOptions } from './session.js';
import { createModelPort } from './model-port.js';
import { App, createTerminalKeySource } from '@blackbear/tui';
import type { ActiveTurn, BannerInfo } from '@blackbear/tui';

/** Clear screen and scrollback, cursor to the top-left (like `cls`). */
const CLEAR_SCREEN = '\x1b[2J\x1b[3J\x1b[H';
/** Wait for the window to stop changing size before redrawing. */
const RESIZE_SETTLE_MS = 120;

function serverLabel(runtime: Runtime, setup: ProviderSetup): string {
  if (setup.provider.id === 'mock') return 'Mock (네트워크 없음)';
  try {
    return new URL(runtime.config.provider.baseUrl ?? '').host;
  } catch {
    return setup.provider.label;
  }
}

/** Details for /status; read fresh each time so model/mode changes show up. */
function statusLines(runtime: Runtime, setup: ProviderSetup, session: Session): string[] {
  const { policy } = runtime;
  const agent = session.agent;
  const admin = policy.sources.admin;
  const endpoints = policy.network.allowedEndpoints.map(formatEndpoint);
  return [
    '상태',
    `  모델      ${agent.model}`,
    `  모드      ${MODE_LABEL[agent.mode]}`,
    `  서버      ${setup.provider.label}`,
    `  최대 반복 ${agent.maxIterations}회`,
    `  도구      ${agent.profile.tools.join(', ') || '없음'} (셸 실행 비활성화)`,
    `  허용 엔드포인트 ${endpoints.length === 0 ? '없음' : endpoints.join(', ')}`,
    `  관리자 정책 ${admin.status === 'loaded' ? '적용' : admin.status === 'absent' ? '없음(기본 거부)' : '무효(기본 거부)'}${admin.override ? ' · 개발용 경로' : ''}`,
    `  세션      ${session.recorder ? `${session.recorder.currentId ?? '새 대화'} · 보존 ${policy.session.retentionDays}일` : '저장 안 함'}`,
    `  로그      ${runtime.logFile}`,
  ];
}

export async function runInteractive(
  runtime: Runtime,
  deps: RuntimeDeps = {},
  sessionOptions: SessionOptions = {},
): Promise<number> {
  const { io, logger } = runtime;
  if (!io.stdinIsTty) {
    throw new BlackbearError(
      ErrorCode.CliNotTty,
      '대화형 모드는 터미널(TTY)에서만 실행할 수 있습니다. 비대화형으로는 `blackbear ask "<질문>"`을 사용하세요.',
    );
  }
  // Provider/policy failures surface here, before the TUI takes over the terminal.
  const setup = createProvider(runtime, deps);
  const session = await createSession(runtime, setup, sessionOptions);
  const active: ActiveTurn = { controller: null };
  const { ui } = runtime.config;

  const banner: BannerInfo = {
    name: 'Blackbear',
    version: cliVersion(),
    tagline: '사내 로컬 LLM 코딩 에이전트',
    target: `${session.model} · ${serverLabel(runtime, setup)}`,
    hint: '/ 명령 · /status 상태 · Alt+Enter 줄바꿈',
  };

  logger.info('tui.start', {
    data: { provider: setup.provider.id, resumed: Boolean(session.resumed) },
  });
  if (ui.clearScreen) process.stdout.write(CLEAR_SCREEN);
  // This is the only reader of the terminal; Ink gets a dummy stdin so keys are never parsed twice.
  const keys = createTerminalKeySource(process.stdin, process.stdout);
  const notices: string[] = [];
  if (session.recorder) {
    session.recorder.onError = (e) => notices.push(`[${e.code}] ${e.message}`);
  }
  const models = createModelPort(runtime, setup, session.agent);
  const status = (): string[] => statusLines(runtime, setup, session);
  // Clears Ink's output and the screen, then prints everything again (resize, /new, /resume).
  let epoch = 0;
  let redraw = (): void => undefined;
  const element = (layoutEpoch: number) => (
    <App
      agent={session.agent}
      events={session.events}
      banner={banner}
      statusLines={status}
      active={active}
      keys={keys}
      sessions={session.recorder}
      models={models}
      initialMessages={session.resumed?.messages ?? []}
      pinInput={ui.pinInput}
      layoutEpoch={layoutEpoch}
      requestRedraw={() => redraw()}
    />
  );
  const instance = render(element(0), {
    exitOnCtrlC: false,
    stdin: new PassThrough() as unknown as NodeJS.ReadStream,
  });

  // On resize the terminal reflows old output unpredictably. Once the size
  // settles, start over: clear the screen and print the conversation again at
  // the new width with the input pinned to the new bottom.
  redraw = () => {
    instance.clear();
    process.stdout.write(CLEAR_SCREEN);
    instance.rerender(element(++epoch));
  };
  let resizeTimer: NodeJS.Timeout | undefined;
  const onResize = (): void => {
    if (!ui.pinInput) return;
    if (resizeTimer) clearTimeout(resizeTimer);
    resizeTimer = setTimeout(redraw, RESIZE_SETTLE_MS);
  };
  process.stdout.on('resize', onResize);

  // Graceful shutdown on external signals: cancel the running turn, then unmount.
  const shutdown = (signal: NodeJS.Signals): void => {
    logger.info('tui.signal', { data: { signal } });
    active.controller?.abort();
    instance.unmount();
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGHUP', shutdown);
  try {
    await instance.waitUntilExit();
  } finally {
    if (resizeTimer) clearTimeout(resizeTimer);
    process.stdout.off('resize', onResize);
    process.off('SIGTERM', shutdown);
    process.off('SIGHUP', shutdown);
    active.controller?.abort();
    keys.dispose();
    session.close();
    logger.info('tui.exit');
  }
  // Session save failures are reported after the UI is gone so they stay visible.
  for (const n of notices) io.stderr.write(`세션 저장 실패: ${n}\n`);
  const savedId = session.recorder?.currentId;
  if (savedId) io.stderr.write(`세션 ${savedId} (이어가기: blackbear --resume ${savedId})\n`);
  return ExitCode.Ok;
}
