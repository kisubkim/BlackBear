// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { render } from 'ink';
import { formatEndpoint } from '@blackbear/policy';
import { BlackbearError, ErrorCode } from '@blackbear/shared';
import { ExitCode, cliVersion } from './io.js';
import { createProvider } from './runtime.js';
import type { Runtime, RuntimeDeps } from './runtime.js';
import { createSession } from './session.js';
import type { SessionOptions } from './session.js';
import { App } from '@blackbear/tui';
import type { ActiveTurn } from '@blackbear/tui';

export async function runInteractive(
  runtime: Runtime,
  deps: RuntimeDeps = {},
  sessionOptions: SessionOptions = {},
): Promise<number> {
  const { io, policy, logger } = runtime;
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

  const endpoints = policy.network.allowedEndpoints.map(formatEndpoint);
  const title = `Blackbear v${cliVersion()}`;
  const subtitle =
    `모델: ${session.model} · 서버: ${setup.provider.label} · 최대 반복: ${session.agent.maxIterations}` +
    ` · 허용 엔드포인트 ${endpoints.length}개 · 셸 실행 비활성화`;

  logger.info('tui.start', { data: { provider: setup.provider.id } });
  const instance = render(
    <App
      agent={session.agent}
      events={session.events}
      title={title}
      subtitle={subtitle}
      active={active}
    />,
    { exitOnCtrlC: false },
  );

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
    process.off('SIGTERM', shutdown);
    process.off('SIGHUP', shutdown);
    active.controller?.abort();
    session.close();
    logger.info('tui.exit');
  }
  return ExitCode.Ok;
}
