// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { homedir } from 'node:os';
import { PassThrough } from 'node:stream';
import { render } from 'ink';
import {
  MODE_LABEL,
  formatEndpoint,
  personalModeBlocked,
  updateUserConfigFile,
  userHomeDir,
} from '@blackbear/policy';
import type { AgentMode } from '@blackbear/policy';
import type { ChatMessage } from '@blackbear/providers';
import { BlackbearError, ErrorCode } from '@blackbear/shared';
import { createClipboardPort } from './clipboard-port.js';
import { createDiagramPort } from './diagram.js';
import { relaunch, searchServiceLabel } from '@blackbear/tools';
import { ExitCode, cliVersion } from './io.js';
import type { Io } from '@blackbear/engine';
import { NO_SERVER_GUIDE, createProvider, createTelemetry } from '@blackbear/engine';
import { performanceText, telemetryText } from './telemetry-text.js';
import { signatureText, trustText } from './policy-text.js';
import type { ProviderSetup, Runtime, RuntimeDeps } from '@blackbear/engine';
import { TaskQueue, createSession } from '@blackbear/engine';
import { serialApprovals } from '@blackbear/core';
import {
  UPDATED_FROM_ENV,
  installOnExit,
  installOnStart,
  updateContext,
} from './commands/update.js';
import {
  skillAddText,
  skillRemoveText,
  skillSourcesText,
  skillUpdateText,
} from './commands/skill.js';
import { backupListText, createBackup, personalMode, restoreBackup } from './maintenance.js';
import {
  checkDue,
  checkForUpdate,
  installKind,
  knownUpdate,
  readUpdateState,
  selfUpdating,
} from './update.js';
import type { UpdateCheck } from './update.js';
import type { Session, SessionOptions } from '@blackbear/engine';
import { createModelPort } from './model-port.js';
import { ConnectionManager } from './connections.js';
import { createSandboxPort } from './sandbox-port.js';
import { createTerminalSetupPort } from './terminal-setup.js';
import { createConfigPort } from './config-port.js';
import {
  AlertCenter,
  App,
  PromptApprovals,
  PromptQuestions,
  FooterLine,
  TerminalTitle,
  createTerminalKeySource,
  noticeStore,
  withFooter,
  renderMarkdown,
} from '@blackbear/tui';
import type { ActiveTurn, BannerInfo, ServerPort, TableRow, TaskPort } from '@blackbear/tui';

/**
 * Full-screen mode uses the terminal's alternate screen (like vim or htop):
 * the app owns the whole screen and scrolls the conversation itself, and the
 * original screen comes back on exit.
 */
const ALT_SCREEN_ON = '\x1b[?1049h\x1b[2J\x1b[H';
const ALT_SCREEN_OFF = '\x1b[?1049l';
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

function statusRows(runtime: Runtime, session: Session): TableRow[] {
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

/** `/mode default`: the mode later sessions start in (user setting `agent.mode`). */
function saveStartMode(runtime: Runtime, mode: AgentMode): void {
  updateUserConfigFile(runtime.user.source.path, (raw) => {
    const agent = { ...((raw['agent'] ?? {}) as Record<string, unknown>) };
    agent['mode'] = mode;
    // Older files kept the approval mode apart; it is part of the mode now (ADR 0007).
    delete agent['approvalMode'];
    raw['agent'] = agent;
  });
}

function serverPort(connections: ConnectionManager): ServerPort {
  return {
    list: () => connections.list(),
    add: async (url, options) => {
      const result = await connections.add(url, options);
      return [`연결을 저장하고 전환했습니다: ${result.name}`, ...result.notes.map((n) => `  ${n}`)];
    },
    use: async (name) => {
      const used = await connections.use(name);
      return `서버를 바꿨습니다: ${name} (${used.server} · ${used.baseUrl} · ${used.model ?? ''}). 다음 실행부터도 이 연결을 씁니다.`;
    },
    remove: (name) => connections.remove(name),
  };
}

/**
 * The alternate screen disappears on exit, so the conversation is printed to
 * the normal screen afterwards and stays in the terminal's scrollback.
 */
function printTranscript(
  io: Io,
  messages: readonly ChatMessage[],
  markdown: boolean,
  columns: number,
): void {
  const parts: string[] = [];
  for (const m of messages) {
    if (m.role === 'user') parts.push(`› ${m.content}`);
    else if (m.role === 'assistant' && m.content.trim() !== '') {
      const rows = markdown
        ? renderMarkdown(m.content.trimEnd(), Math.max(20, columns - 2))
        : [m.content.trimEnd()];
      parts.push(rows.map((row, i) => (i === 0 ? '✦ ' : '  ') + row).join('\n'));
    }
  }
  if (parts.length > 0) io.stdout.write(`${parts.join('\n\n')}\n\n`);
}

/** First-screen guidance without an LLM server, with the addresses the policy allows. */
function noServerNotes(runtime: Runtime, setup: { blocked?: string }): string[] {
  // The configured server or model was refused: why, and what to do here.
  if (setup.blocked) return [setup.blocked];
  const admin = runtime.admin.source;
  // A PC without any company policy (at home): personal mode first (ADR 0033).
  if (admin.status !== 'loaded' && personalModeBlocked(runtime.systemPolicyPath) === null) {
    return [
      '이 PC에는 회사 정책이 없어 모든 서버가 막힌 기본 거부 상태입니다.',
      '회사 밖에서 혼자 쓰는 PC라면: /personal on → 흑곰을 다시 시작 → /server add 로 서버(예: Ollama http://127.0.0.1:11434/v1)를 넣으세요. 개인 모드에서는 사용자가 정책을 정하고 그 책임도 사용자에게 있습니다.',
    ];
  }
  if (admin.personal === true) {
    return [`${NO_SERVER_GUIDE} 개인 모드라 넣은 서버는 개인 정책의 허용 목록에 더해집니다.`];
  }
  const allowed = runtime.policy.network.allowedEndpoints.map(formatEndpoint);
  return [
    NO_SERVER_GUIDE,
    allowed.length > 0
      ? `관리자 정책이 허용한 서버 주소: ${allowed.join(', ')}`
      : '관리자 정책이 허용한 서버 주소가 없습니다. 관리자에게 정책(network.model)을 받으세요(blackbear doctor 로 확인).',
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
  // A newer version is installed before anything starts, then run in its place (ADR 0039).
  const installed = await installOnStart(runtime, updateContext(runtime, deps), deps);
  if (installed !== null) {
    io.stderr.write(`흑곰 ${installed}로 다시 시작합니다.\n`);
    logger.info('update.restarted', { data: { version: installed } });
    return relaunch(process.execPath, process.argv.slice(1), {
      ...io.env,
      [UPDATED_FROM_ENV]: cliVersion(),
    });
  }
  // Provider/policy failures surface here, before the TUI takes over the terminal.
  // Without a server yet (e.g. a fresh MSI install), start anyway and say what to do first.
  const setup = createProvider(runtime, deps, true, true);
  const approvals = new PromptApprovals();
  const questions = new PromptQuestions();
  const telemetry = createTelemetry(runtime, deps);
  // One approval question on screen at a time, whoever asks: this conversation,
  // its sub-agents or a background task (ADR 0025).
  const shared = serialApprovals(approvals);
  const session = await createSession(runtime, setup, {
    ...sessionOptions,
    approvals: shared,
    questions,
    telemetry,
  });
  // Background tasks use the server and model this conversation uses at that moment.
  const tasks = new TaskQueue({
    runtime,
    setup: () => ({
      provider: session.agent.llm,
      model: session.agent.model,
      apiKeyMissing: false,
    }),
    approvals: shared,
    telemetry,
    webSearch: () => session.agent.webSearch === 'on',
  });
  // The screen's view of the queue; applying a work copy goes through this
  // conversation's change journal (/undo) and the shared approval line.
  const taskPort: TaskPort = {
    get maxParallel() {
      return tasks.maxParallel;
    },
    add: (prompt, mode, options) => tasks.add(prompt, mode, options),
    list: () => tasks.list(),
    get: (id) => tasks.get(id),
    cancel: (id) => tasks.cancel(id),
    onChange: (listener) => tasks.onChange(listener),
    diff: async (id) => {
      const plan = await tasks.plan(id);
      return {
        files: plan.changes.map((c) => ({
          path: c.relative,
          created: c.created,
          added: c.preview.added,
          removed: c.preview.removed,
          lines: c.preview.lines,
        })),
        conflicts: plan.conflicts,
        skipped: plan.skipped,
      };
    },
    apply: (id, signal) =>
      tasks.apply(id, { journal: session.agent.changes, approvals: shared, signal }),
    discard: (id) => tasks.discard(id),
  };
  const connections = new ConnectionManager(runtime, session.agent, deps.fetch);
  const active: ActiveTurn = { controller: null };
  const { ui } = runtime.config;

  const banner: BannerInfo = {
    name: 'Blackbear',
    version: cliVersion(),
    tagline: '사내 로컬 LLM 코딩 에이전트',
    target: `${session.model} · ${serverLabel(runtime, setup)}`,
    hint: '/ 명령 · /status 상태 · Shift+Enter 줄바꿈 · 휠/PgUp 스크롤',
  };

  logger.info('tui.start', {
    data: { provider: setup.provider.id, resumed: Boolean(session.resumed) },
  });
  process.stdout.write(ALT_SCREEN_ON);
  // This is the only reader of the terminal; Ink gets a dummy stdin so keys are never parsed twice.
  const keys = createTerminalKeySource(process.stdin, process.stdout, { mouse: ui.mouse });
  const notices: string[] = [];
  const exitNotes: string[] = [];
  const alerts = new AlertCenter();
  const footer = new FooterLine();
  const screen = withFooter(process.stdout, footer);
  // Written straight to the terminal: the title is not part of Ink's frames.
  const title = ui.terminalTitle
    ? new TerminalTitle((data) => process.stdout.write(data))
    : undefined;
  if (session.recorder) {
    session.recorder.onError = (e) => {
      notices.push(`[${e.code}] ${e.message}`);
      alerts.push('error', `세션 저장 실패: [${e.code}] ${e.message}`);
    };
  }
  // Things worth knowing at start: they are also in `policy show`, but nobody looks there first.
  for (const note of runtime.policy.notes) alerts.push('warn', `정책: ${note.detail}`);
  // First-run config and the admin's default server (ADR 0027).
  for (const n of runtime.notices) alerts.push('info', n);
  // Started again right after an update at start (ADR 0039).
  const updatedFrom = io.env[UPDATED_FROM_ENV];
  if (updatedFrom)
    alerts.push('info', `흑곰을 ${cliVersion()}로 업데이트했습니다(이전 ${updatedFrom}).`);
  // A policy a user could change gives no security guarantee (ADR 0012).
  if (runtime.admin.trust?.level === 'unmanaged') {
    alerts.push('warn', `정책: ${trustText(runtime.admin).replaceAll('\n', ' ')}`);
  }
  if (signatureText(runtime.admin).warn) {
    alerts.push('warn', `정책: ${signatureText(runtime.admin).text}`);
  }
  // A newer version on the admin's mirror (ADR 0015): one already known at once,
  // a due check in the background so the start is never slowed down.
  const updates = updateContext(runtime, deps);
  let updateFound: UpdateCheck | null = null;
  // A new version shows at the right end of the line above the input (ADR 0028).
  const updateNotice = noticeStore();
  const announce = (version: string, signed: boolean): void => {
    if (!updates.policy.notify) return;
    // Installed at exit only for a per-user install (an MSI install is the admin's to update),
    // and only from a signed release list.
    const selfUpdates =
      updates.policy.mode === 'auto' &&
      signed &&
      selfUpdating(installKind(process.argv[1] ?? '', process.platform));
    updateNotice.set(
      selfUpdates ? `새 버전 ${version} 준비됨 · 다시 시작하면 적용` : `새 버전 ${version} 있음`,
    );
  };
  const known = knownUpdate(updates);
  if (known) announce(known, readUpdateState(updates.home).signed === true);
  if (checkDue(updates)) {
    void checkForUpdate(updates).then((check) => {
      updateFound = check;
      if (check.status === 'available' && check.target && check.target !== known) {
        announce(check.target, check.signed);
      }
    });
  }
  if (setup.apiKeyMissing) {
    alerts.push(
      'warn',
      `API 키 환경 변수 ${runtime.config.provider.apiKeyEnv ?? ''}이(가) 비어 있습니다`,
    );
  }
  const app = (
    <App
      agent={session.agent}
      events={session.events}
      banner={banner}
      statusRows={() => statusRows(runtime, session)}
      active={active}
      keys={keys}
      sessions={session.recorder}
      models={createModelPort(runtime, session.agent, connections)}
      servers={serverPort(connections)}
      diagram={createDiagramPort(userHomeDir(io.env))}
      efforts={{
        current: () => connections.effortView(session.agent.model),
        save: (spec) => connections.setEfforts(session.agent.model, spec),
      }}
      sandbox={createSandboxPort(runtime, session.agent)}
      personal={runtime.admin.source.personal === true}
      skillSources={{
        add: (url, confirmed) => skillAddText(runtime, url, confirmed, `/skill add ${url} yes`),
        update: (name) => skillUpdateText(runtime, name),
        remove: (name) => skillRemoveText(runtime, name),
        sources: () => skillSourcesText(runtime),
      }}
      mcp={{
        status: () => session.mcp.status(),
        reconnect: (name) => session.mcp.reconnect(session.tools, name),
        prompts: (signal, server) => session.mcp.prompts(signal, server),
        promptText: (server, prompt, args, signal) =>
          session.mcp.promptText(server, prompt, args, signal),
      }}
      maintenance={{
        personal: (action) => personalMode(runtime, action),
        backup: () => createBackup(runtime),
        backups: () => backupListText(runtime),
        restore: (which) => restoreBackup(runtime, which),
      }}
      terminalSetup={createTerminalSetupPort({
        env: runtime.io.env,
        platform: process.platform,
        home: homedir(),
      })}
      tasks={taskPort}
      config={createConfigPort(runtime, session.agent)}
      saveMode={(mode) => saveStartMode(runtime, mode)}
      clipboard={createClipboardPort(io.cwd, runtime.policy, logger, process.platform, io.env)}
      initialMessages={session.resumed?.messages ?? []}
      startNotes={setup.noServer ? noServerNotes(runtime, setup) : []}
      notice={updateNotice}
      approvals={approvals}
      questions={questions}
      alerts={alerts}
      workspace={io.cwd}
      markdown={ui.markdown}
      footer={footer}
      {...(title ? { title } : {})}
    />
  );
  const instance = render(app, {
    exitOnCtrlC: false,
    // The guidance row is written into the last screen row after each frame (footer.ts).
    stdout: screen.stream,
    stdin: new PassThrough() as unknown as NodeJS.ReadStream,
    // Ink 6.8's incremental mode moves up one row too few when its output ends
    // with a newline, so every later frame lands one row lower (stale rows, the
    // separator and status line pushed off). The standard mode erases and
    // rewrites the frame inside a synchronized update, which does not flicker.
    incrementalRendering: false,
  });

  // After a resize the terminal may leave stale cells behind; repaint from a clean screen.
  let resizeTimer: NodeJS.Timeout | undefined;
  const onResize = (): void => {
    if (resizeTimer) clearTimeout(resizeTimer);
    // By now Ink has drawn the frame for the new size; repaint it on a clean screen.
    resizeTimer = setTimeout(() => screen.repaint(), RESIZE_SETTLE_MS);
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
    // Background tasks end with the program; what they did so far is saved.
    const unfinished = tasks.list().filter((t) => t.status === 'queued' || t.status === 'running');
    tasks.cancelAll();
    await Promise.race([tasks.idle(), new Promise((r) => setTimeout(r, 3_000))]);
    for (const left of tasks.leftovers()) {
      exitNotes.push(
        `작업 #${left.id}의 변경을 합치지 않았습니다. 복사본: ${left.copyRoot ?? ''} (14일 뒤 지워짐)`,
      );
    }
    keys.dispose();
    title?.reset();
    process.stdout.write(ALT_SCREEN_OFF);
    session.close();
    if (unfinished.length > 0) {
      exitNotes.push(
        `끝나지 않은 백그라운드 작업 ${unfinished.length}개를 멈췄습니다(지금까지의 대화는 /resume 으로 볼 수 있음)`,
      );
    }
    logger.info('tui.exit', { data: { ...telemetry.summary() } });
    // Whatever is left goes to the collector (if any), waiting a few seconds at most.
    await telemetry.shutdown();
  }
  if (ui.printTranscriptOnExit) {
    printTranscript(
      io,
      session.agent.conversation.messages,
      ui.markdown,
      process.stdout.columns > 0 ? process.stdout.columns : 80,
    );
  }
  // Session save failures are reported after the UI is gone so they stay visible.
  for (const n of notices) io.stderr.write(`세션 저장 실패: ${n}\n`);
  for (const n of exitNotes) io.stderr.write(`[작업] ${n}\n`);
  const savedId = session.recorder?.currentId;
  if (savedId) io.stderr.write(`세션 ${savedId} (이어가기: blackbear --resume ${savedId})\n`);
  await installOnExit(runtime, updates, updateFound, deps);
  return ExitCode.Ok;
}
