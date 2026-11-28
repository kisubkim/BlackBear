// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { initPrompt, savePrompt, sessionRecordPath } from '@blackbear/core';
import type { Agent, ContextUsage } from '@blackbear/core';
import { PROJECT_INSTRUCTIONS_FILE, PROJECT_STATUS_FILE } from '@blackbear/tools';
import type { McpPromptInfo, McpServerStatus, ProjectFiles } from '@blackbear/tools';
import type { AgentMode, Isolation } from '@blackbear/policy';
import { AGENT_MODES, MODE_LABEL, isAgentMode, isResearch, modeRank } from '@blackbear/policy';
import { DEFAULT_EFFORTS, EFFORT_LEVELS, effortAllowed, parseEffort } from '@blackbear/providers';
import type { ChatMessage, EffortLevel, EffortSpec } from '@blackbear/providers';
import type { LoadedSession, SessionSummary } from '@blackbear/session';
import { CommandRegistry } from './commands.js';
import { RESUME_POPUP_ITEMS, formatTime } from './session-browser.js';
import { compactCount, padToWidth } from './width.js';
import type { CommandIo, SlashCommand } from './commands.js';
import type { TableRow } from './transcript.js';
import type { FormSpec } from './form.js';
import { configForm, sandboxForm, serverAddForm } from './forms.js';

/** Session operations the TUI needs; implemented by the CLI's SessionRecorder. */
export interface SessionPort {
  readonly currentId: string | undefined;
  /** Most recent first: this workspace, or all with `all`; at most `limit` (default 20). */
  list(all?: boolean, limit?: number): SessionSummary[];
  resume(idOrPrefix: string): LoadedSession;
  startNew(): void;
  /**
   * Saves the (compacted) conversation as a new session, leaving the previous
   * one as it was; returns the previous session's id.
   */
  continueInNew(): string | undefined;
}

export interface ModelChoice {
  id: string;
  /** False when the admin policy has no profile for this model. */
  allowed: boolean;
  /** Saved connection (`/server`) serving the model; absent for the unsaved current server. */
  connection?: string | undefined;
  /** The model in use right now. */
  current?: boolean | undefined;
}

/**
 * Model operations; the implementation enforces the policy and audits changes.
 * The list covers every saved connection, so choosing a model on another
 * server switches to that server.
 */
export interface ModelPort {
  list(): Promise<ModelChoice[]>;
  select(id: string, connection?: string): Promise<{ ok: true } | { ok: false; reason: string }>;
}

/** "/model gemma4:12b @ollama" → model and connection ("@연결" is optional). */
export function parseModelArg(args: string): { id: string; connection?: string } {
  const at = args.lastIndexOf(' @');
  if (at < 0) return { id: args.trim() };
  return { id: args.slice(0, at).trim(), connection: args.slice(at + 2).trim() };
}

/** A saved LLM server connection as `/server` shows it. */
export interface ServerEntry {
  name: string;
  server: string;
  baseUrl: string;
  model?: string | undefined;
  toolCalling: boolean;
  contextTokens?: number | undefined;
  current: boolean;
  /** Why the admin policy does not allow this address now. */
  denied?: string | undefined;
}

export interface ServerAddOptions {
  name?: string;
  /** Environment variable holding the API key (never the key itself). */
  apiKeyEnv?: string;
  /** Context window when the server does not report it (Ollama, llama.cpp). */
  contextTokens?: number;
  /** The model to use; omitted = chosen from the server's list. */
  model?: string;
}

/** "<url> [name] [key=ENV] [context=N]" → url and options, or an error message. */
export function parseServerAdd(
  tokens: readonly string[],
): { ok: true; url: string; options: ServerAddOptions } | { ok: false; message: string } {
  const [url, ...rest] = tokens;
  if (url === undefined) {
    return { ok: false, message: '주소가 필요합니다. 예: add http://10.0.0.5:8000 사내vllm' };
  }
  const options: ServerAddOptions = {};
  for (const token of rest) {
    if (token.startsWith('key=')) options.apiKeyEnv = token.slice(4);
    else if (token.startsWith('model=')) options.model = token.slice(6);
    else if (token.startsWith('context=')) {
      const value = Number(token.slice(8));
      if (!Number.isInteger(value) || value < 512) {
        return { ok: false, message: 'context= 에는 512 이상의 정수(토큰 수)를 적으세요.' };
      }
      options.contextTokens = value;
    } else if (options.name === undefined) options.name = token;
    else return { ok: false, message: `불필요한 인자입니다: ${token}` };
  }
  return { ok: true, url, options };
}

/**
 * Saved connections. The implementation checks every address and model
 * against the admin policy; methods throw with a message for the person.
 */
/** Reasoning effort levels of the model in use (`/effort`); where they came from. */
export interface EffortView {
  model: string;
  /** Saved connection the levels are stored with; null when they cannot be saved. */
  connection: string | null;
  spec: EffortSpec;
  /** connection = set by the user, preset = known model, default = common levels. */
  source: 'connection' | 'preset' | 'default';
}

/** Opens a Mermaid diagram as a picture (a local page in the browser); returns where it was written. */
export interface DiagramPort {
  open(source: string): Promise<string>;
}

export interface EffortPort {
  current(): EffortView;
  /** Saves the levels for the model in use; null removes the setting (back to preset/default). */
  save(spec: Pick<EffortSpec, 'levels' | 'numbers'> | null): EffortView;
}

export interface ServerPort {
  list(): ServerEntry[];
  /** Looks at the server, saves it and switches to it; returns what was found. */
  add(url: string, options: ServerAddOptions): Promise<string[]>;
  /** Switches to a saved connection; returns a one-line summary. */
  use(name: string): Promise<string>;
  remove(name: string): void;
}

/** Where and how commands run (`/sandbox`, ADR 0006). */
export interface SandboxView {
  enabled: boolean;
  isolation: Isolation | null;
  /** Isolations the admin allows that can run here. */
  choices: readonly { id: Isolation; label: string; level: 'L0' | 'L2' }[];
  label: string;
  level: 'L0' | 'L2' | null;
  writable: readonly string[];
  gitWritable: boolean;
  showHome: boolean;
  network: 'deny-all' | 'allowlist';
}

export interface SandboxChange {
  isolation?: Isolation;
  writable?: string[];
  gitWritable?: boolean;
  showHome?: boolean;
  network?: 'deny-all' | 'allowlist';
}

/** Saves sandbox choices within the admin policy; `set` returns notes on what was not applied. */
export interface SandboxPort {
  view(): SandboxView;
  set(change: SandboxChange): string[];
  /** Runs the isolation check (network cut off) and says what it found. */
  check(): Promise<string>;
}

/** One user setting `/config` can change, next to the admin limit and the value in effect. */
export interface ConfigSetting {
  /** Name used in `/config <key> <value>`. */
  key: string;
  label: string;
  /** The user's own value ("설정 안 함" when unset). */
  mine: string;
  /** What the admin policy allows or sets. */
  admin: string;
  /** The value in effect now. */
  effective: string;
  /** When a change takes effect ("바로", "다음 실행부터"). */
  applies: string;
  /** Accepted values, for the help line. */
  values: string;
  /**
   * For the `/config` dialog: the user's own value as typed with the command
   * ("" when unset), and the choices when it is one of a few.
   */
  input?: { value: string; choices?: readonly { value: string; label: string }[] };
}

/**
 * `/config` backend: user settings checked against the admin policy (a
 * user value can only narrow it), and the admin policy itself to read.
 */
export interface ConfigPort {
  settings(): readonly ConfigSetting[];
  /** Admin-only items: shown, never changed here. */
  adminRows(): readonly TableRow[];
  /** Saves one setting ("default" removes it); returns what happened. Throws with the reason when refused. */
  set(key: string, value: string): string;
  /** The whole effective policy, as `blackbear policy show` prints it. */
  policyText(): string;
  paths(): { user: string; admin: string };
}

/** A background task as the screen sees it (ADR 0025; engine TaskQueue). */
export interface TaskView {
  id: number;
  title: string;
  mode: AgentMode;
  /** queued, running, or how the turn ended (completed, cancelled, …). */
  status: string;
  iteration: number;
  step: string;
  files: number;
  sessionId?: string;
  answer?: string;
  error?: string;
  /** Works in a copy of the workspace (ADR 0026). */
  isolated?: boolean;
  /** What the copy changed (isolated tasks, once ended). */
  changes?: {
    path: string;
    kind: 'added' | 'modified' | 'deleted';
    added: number;
    removed: number;
  }[];
  /** The copy's changes went in, or were thrown away. */
  outcome?: 'applied' | 'discarded';
}

/** A file an isolated task would write into the workspace (`/task diff`). */
export interface TaskFileDiff {
  path: string;
  created: boolean;
  added: number;
  removed: number;
  lines: readonly string[];
}

export interface TaskPort {
  /** Tasks at once (admin agent.tasks.maxParallel, lowered by the user); 0 = off. */
  readonly maxParallel: number;
  add(prompt: string, mode: AgentMode, options?: { isolated?: boolean }): TaskView;
  /** An ended isolated task's changes against the workspace as it is now. */
  diff(id: number): Promise<{
    files: TaskFileDiff[];
    conflicts: string[];
    skipped: { path: string; reason: string }[];
  }>;
  /** Writes them into the workspace after one approval; returns lines to show. */
  apply(id: number, signal: AbortSignal): Promise<string[]>;
  /** Throws the copy away. */
  discard(id: number): Promise<void>;
  list(): TaskView[];
  get(id: number): TaskView | undefined;
  cancel(id: number): boolean;
  onChange(
    listener: (task: TaskView, change: 'added' | 'started' | 'progress' | 'ended') => void,
  ): () => void;
}

const TASK_STATUS_TEXT: Readonly<Record<string, string>> = {
  queued: '대기',
  running: '진행 중',
  completed: '완료',
  cancelled: '취소됨',
  timeout: '시간 초과',
  max_iterations: '호출 한도에서 멈춤',
  stuck: '진전 없어 멈춤',
  error: '실패',
};

export function taskStatusText(status: string): string {
  return TASK_STATUS_TEXT[status] ?? status;
}

/** What `/terminal-setup` would do to make Shift+Enter a line break. */
export interface TerminalSetupPlan {
  /** ready: can be added · done: already there · applied: just added · manual/unsupported: by hand. */
  status: 'ready' | 'done' | 'applied' | 'manual' | 'unsupported';
  terminal: string;
  path?: string;
  backup?: string;
  note?: string;
  /** What to add by hand. */
  snippet: readonly string[];
}

export interface TerminalSetupPort {
  plan(): Promise<TerminalSetupPlan>;
  /** Adds the key binding (with a backup of the file); returns the new state. */
  apply(): Promise<TerminalSetupPlan>;
}

/** Personal mode and backups (ADR 0033, 0034); each returns the text to show or throws. */
export interface MaintenancePort {
  personal(action: 'on' | 'off' | 'status'): string;
  backup(): string;
  backups(): string;
  restore(which: string): string;
}

/** Skills from an address (`/skill add|update|remove|sources`, ADR 0038); each returns text or throws. */
export interface SkillSourcePort {
  add(url: string, confirmed: boolean): Promise<string>;
  update(name?: string): Promise<string>;
  remove(name: string): Promise<string>;
  sources(): string;
}

export interface AppContext {
  agent: Agent;
  /** `/skill add|update|remove|sources`; null where not offered. */
  skillSources: SkillSourcePort | null;
  /** `/personal`, `/backup`, `/restore`; null where they are not offered. */
  maintenance: MaintenancePort | null;
  /** MCP servers of the session (`/mcp`, ADR 0035, 0037); null where none are offered. */
  mcp: McpPort | null;
  sandbox: SandboxPort | null;
  /** Shift+Enter setup of the terminal (`/terminal-setup`); null where not offered. */
  terminalSetup: TerminalSetupPort | null;
  /** Background tasks (`/task`); null where they are not offered. */
  tasks: TaskPort | null;
  /** User settings and the admin policy (`/config`); null where nothing is saved. */
  config: ConfigPort | null;
  /** Saves the mode a session starts in (user settings); null where nothing is saved. */
  saveMode: ((mode: AgentMode) => void) | null;
  sessions: SessionPort | null;
  models: ModelPort;
  servers: ServerPort | null;
  /** Effort levels per model (`/effort`, `/effort edit`); null = the common levels, not saved. */
  efforts: EffortPort | null;
  /** Puts text on the clipboard (`/copy`); resolves to whether it got there. */
  copy(text: string): Promise<boolean>;
  /** Mermaid in the browser (`/diagram`); null where it cannot be opened. */
  diagram: DiagramPort | null;
  /** Opens the editor for the effort levels of the model in use. */
  openEffortEditor(): void;
  /** Fetches the model list again (after switching servers). */
  reloadModels(): void;
  /** Prints a restored conversation into the scrollback. */
  /**
   * Clears the screen and shows only the banner, `messages` (a restored or
   * new conversation) and an optional note: the previous conversation is not
   * left on screen.
   */
  resetScreen(messages: readonly ChatMessage[], note?: string): void;
  /** Models from the server (fetched once at start), for /model choices. */
  modelChoices: readonly ModelChoice[];
  /** Rows shown by /status (server, limits, policy, project files). */
  statusRows(): readonly TableRow[];
  /** Switches answers between Markdown rendering and raw text; returns the new state. */
  toggleMarkdown(): boolean;
  /** Whether answers are shown formatted now. */
  markdownOn(): boolean;
  /** Opens the alert list above the input. */
  openAlerts(): void;
  /**
   * Opens a dialog in the middle of the screen for several values at once;
   * null where it cannot be shown (the command then takes its arguments).
   */
  openForm: ((spec: FormSpec) => void) | null;
}

export const KEY_HELP = [
  '단축키',
  '  Enter            전송          Shift+Enter  줄바꿈 (처음 한 번 /terminal-setup, Ctrl+Enter·Ctrl+J·Alt+Enter도 됨)',
  '  ↑/↓              줄 이동, 첫/마지막 줄에서는 입력 기록',
  '  Ctrl+A/E, Home/End  줄 처음/끝   Ctrl+←/→  단어 이동',
  '  Ctrl+U/K         줄 앞/뒤 지우기   Ctrl+W  단어 지우기',
  '  /                명령 목록(↑↓ 선택, Enter 실행, Tab 완성, Esc 닫기)',
  '  Shift+Tab        모드 전환 (Plan → 수동 → 편집 자동 → 자동, 관리자가 허용한 것만)   /mode 로도 전환 (자료 조사는 /mode research)',
  '  ?                (입력창이 비었을 때) 이 도움말',
  '  응답 중 Enter     입력을 대기열에 넣고 응답이 끝나면 차례로 처리 (Esc: 취소하고 대기열을 입력창으로)',
  '  Esc              응답 취소 / 입력 지우기   Ctrl+C  복사(선택, 없으면 입력)   Ctrl+V  붙여넣기   Ctrl+D  끝내기',
  '  휠, PgUp/PgDn    대화 스크롤',
  '  마우스 드래그     대화 글자 선택 → 놓으면 클립보드에 복사 (선택 중 Ctrl+C 다시 복사, Esc 해제)',
  '                   /copy 마지막 답변 원문 복사 · 입력창 글자는 Shift+드래그(터미널 기능)',
  '  Ctrl+O           도구 줄 아래에 도구가 돌려준 결과(파일 내용·검색 결과 등) 펼치기/접기',
  '  승인 질문         1 이번만 허용 · 2 이 세션 동안 허용(파일 쓰기는 같은 파일만) · 3/Esc 거부 (클릭 가능)',
  '                   파일 변경 diff는 휠·PgUp/PgDn으로 스크롤',
  '  F2               알림 목록 열기/닫기 (상태줄 오른쪽 알림 클릭, /alerts 도 같음)',
  '  Ctrl+R           이어갈 세션 전체 목록 (대화 영역 전체, 입력해서 찾기·Enter 열기·Esc 닫기)',
].join('\n');

const help: SlashCommand<AppContext> = {
  name: 'help',
  aliases: ['?'],
  description: '단축키와 명령 목록',
  whileBusy: true,
  run: (_args, _ctx, io) => {
    const commands = registry
      .list()
      .map((c) => `  ${padToWidth(`/${c.name}${c.args ? ` ${c.args}` : ''}`, 20)} ${c.description}`)
      .join('\n');
    io.print('info', `${KEY_HELP}\n\n명령\n${commands}`);
  },
};

const newConversation: SlashCommand<AppContext> = {
  name: 'new',
  aliases: ['clear'],
  description: '새 대화 시작 (이전 대화는 세션으로 남음)',
  run: (_args, ctx) => {
    if (ctx.sessions) ctx.sessions.startNew();
    else ctx.agent.conversation.clear();
    // "For this session" approvals do not carry over into a new conversation.
    ctx.agent.resetApprovals();
    ctx.resetScreen(
      [],
      ctx.sessions
        ? '새 대화를 시작합니다. 이전 대화는 /resume 으로 다시 열 수 있습니다.'
        : '대화 기록을 초기화했습니다.',
    );
  },
};

const model: SlashCommand<AppContext> = {
  name: 'model',
  args: '[모델 ID] [@연결]',
  description: '모델 목록 보기 / 바꾸기 (저장된 모든 서버, 정책이 허용한 모델만)',
  whileBusy: true,
  complete: (prefix, ctx) =>
    ctx.modelChoices
      .filter((m) => m.allowed && m.id.startsWith(prefix))
      .map((m) => ({
        value: m.connection ? `${m.id} @${m.connection}` : m.id,
        label: m.id,
        description: [m.connection ? `@${m.connection}` : '', m.current ? '현재 모델' : '']
          .filter((t) => t !== '')
          .join(' · '),
      })),
  run: async (args, ctx, io) => {
    if (args === '') {
      let choices: readonly ModelChoice[];
      try {
        choices = await ctx.models.list();
      } catch (err) {
        io.print(
          'error',
          `모델 목록을 가져오지 못했습니다: ${err instanceof Error ? err.message : String(err)}`,
        );
        return;
      }
      const lines = choices.map(
        (c) =>
          `  ${c.current ? '*' : ' '} ${c.id}${c.connection ? `  @${c.connection}` : ''}${c.allowed ? '' : '  (정책상 사용 불가)'}`,
      );
      io.print(
        'info',
        `현재 모델: ${ctx.agent.model}\n${lines.join('\n') || '  (서버 모델 없음)'}`,
      );
      return;
    }
    const { id, connection } = parseModelArg(args);
    const result = await ctx.models.select(id, connection);
    if (result.ok) checkEffort(ctx, io);
    if (!result.ok) {
      io.print('error', result.reason);
      return;
    }
    ctx.reloadModels();
    io.print(
      'info',
      ctx.agent.busy
        ? `지금 응답이 끝나면 모델이 ${id}(으)로 바뀝니다${connection ? ` (연결: ${connection})` : ''}. 지금 응답은 ${ctx.agent.model}(으)로 마칩니다.`
        : `모델을 ${id}(으)로 바꿨습니다${connection ? ` (연결: ${connection})` : ''}. 모드: ${MODE_LABEL[ctx.agent.mode]}`,
    );
  },
};

/** The note for a held mode change that will empty the conversation (ADR 0021 §8). */
function crossesResearchText(before: AgentMode, after: AgentMode): string {
  return isResearch(before) !== isResearch(after)
    ? ' 그때 대화는 새로 시작합니다(이전 대화는 /resume).'
    : '';
}

/** "/mode default auto" → start mode to save; otherwise null. */
function defaultModeArg(args: string): string | null {
  const match = /^default(?:\s+(\S+))?$/i.exec(args);
  return match ? (match[1] ?? '').toLowerCase() : null;
}

const mode: SlashCommand<AppContext> = {
  name: 'mode',
  args: '[모드 | default <모드>]',
  description:
    '모드 보기 / 바꾸기 (research · plan · manual · auto-edit · auto), default로 시작 모드 저장',
  whileBusy: true,
  complete: (prefix, ctx) => [
    ...ctx.agent.modes
      .filter((m) => m.startsWith(prefix))
      // "auto" typed in full must not pick "auto-edit".
      .sort((x, y) => Number(y === prefix) - Number(x === prefix))
      .map((m) => ({
        value: m,
        label: m,
        description: `${MODE_LABEL[m]} - ${ctx.agent.describeMode(m)}${m === ctx.agent.mode ? ' · 현재' : ''}`,
      })),
    ...(ctx.saveMode && 'default'.startsWith(prefix) && prefix !== ''
      ? [
          {
            value: 'default ',
            label: 'default',
            description: '시작 모드로 저장: /mode default <모드>',
          },
        ]
      : []),
  ],
  run: (args, ctx, io) => {
    const selectable = ctx.agent.modes;
    if (args === '') {
      io.table(
        '모드 (Shift+Tab으로 전환, /mode default <모드> 로 시작 모드 저장)',
        AGENT_MODES.map((m) => ({
          label: `${m === ctx.agent.mode ? '● ' : '  '}${MODE_LABEL[m]}`,
          value: `${m} · ${
            selectable.includes(m)
              ? ctx.agent.describeMode(m)
              : modeRank(m) > modeRank(ctx.agent.profile.maxMode)
                ? '이 모델의 보안 프로필 상한 초과'
                : isResearch(m) && !ctx.agent.researchAvailable
                  ? '웹 검색 서버가 없어 쓸 수 없음(관리자 정책 web.search)'
                  : '관리자 정책이 허용하지 않음'
          }`,
        })),
      );
      io.print(
        'info',
        '자동·승인은 관리자 정책(modes.approval)에 따릅니다. 민감 파일·.git·작업 폴더 밖 쓰기 금지와 /undo 는 어느 모드에서나 그대로입니다.',
      );
      return;
    }
    const saving = defaultModeArg(args);
    const requested = saving ?? args.toLowerCase();
    if (saving === '') {
      io.print('error', `저장할 모드를 지정하세요: /mode default <${selectable.join('|')}>`);
      return;
    }
    if (!isAgentMode(requested)) {
      io.print('error', `알 수 없는 모드입니다: ${requested} (${AGENT_MODES.join(', ')})`);
      return;
    }
    if (!selectable.includes(requested)) {
      io.print('error', `${MODE_LABEL[requested]} 모드는 정책상 쓸 수 없습니다.`);
      return;
    }
    const hadMessages = ctx.agent.conversation.length > 0;
    const busy = ctx.agent.busy;
    const now = ctx.agent.setMode(requested);
    const line = busy
      ? `지금 응답이 끝나면 ${MODE_LABEL[now]} 모드로 바뀝니다. 지금 응답은 ${MODE_LABEL[ctx.agent.mode]} 모드로 마칩니다.${crossesResearchText(ctx.agent.mode, now)}`
      : `모드: ${MODE_LABEL[now]} - ${ctx.agent.describeMode(now)}`;
    if (busy) {
      io.print('info', line);
    } else if (hadMessages && ctx.agent.conversation.length === 0) {
      // Research and workspace conversations never mix (ADR 0021 §8).
      ctx.resetScreen(
        [],
        `${line}\n${isResearch(now) ? '자료 조사는' : '작업 폴더 작업은'} 새 대화로 시작합니다. 이전 대화는 /resume 으로 다시 열 수 있습니다.`,
      );
    } else {
      io.print('info', line);
    }
    if (isResearch(now) && saving === null && !busy) {
      io.print(
        'info',
        `조사 폴더: ${ctx.agent.researchDir ?? '(없음)'} - 파일 도구는 이 폴더 안에서만 동작하고, 웹 검색은 켜져 있습니다.`,
      );
    }
    if (saving === null) return;
    if (!ctx.saveMode) {
      io.print('error', '이 실행에서는 시작 모드를 저장할 수 없습니다.');
      return;
    }
    try {
      ctx.saveMode(now);
      io.print(
        'info',
        `다음 실행부터 ${MODE_LABEL[now]} 모드로 시작합니다(사용자 설정 agent.mode).`,
      );
    } catch (err) {
      io.print(
        'error',
        `시작 모드를 저장하지 못했습니다: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  },
};

const undo: SlashCommand<AppContext> = {
  name: 'undo',
  description: '이 세션의 마지막 파일 변경 되돌리기',
  run: async (_args, ctx, io) => {
    try {
      const record = await ctx.agent.undoLastChange();
      io.print(
        'info',
        record.created
          ? `되돌렸습니다: ${record.relative} (새로 만든 파일을 삭제)`
          : `되돌렸습니다: ${record.relative} (변경 전 내용으로 복원)`,
      );
    } catch (err) {
      io.print('error', err instanceof Error ? err.message : String(err));
    }
  },
};

const STATE_TEXT = {
  current: '되돌리기 가능',
  modified: '이후 수정됨',
  missing: '파일 없음',
  undone: '되돌림',
} as const;

const changes: SlashCommand<AppContext> = {
  name: 'changes',
  description: '이 세션에서 바꾼 파일 목록',
  whileBusy: true,
  run: async (_args, ctx, io) => {
    const records = ctx.agent.changes.list();
    if (records.length === 0) {
      io.print('info', '이 세션에서 바꾼 파일이 없습니다.');
      return;
    }
    const next = ctx.agent.changes.lastUndoable();
    const lines = await Promise.all(
      records.map(async (r) => {
        const state = await ctx.agent.changes.state(r);
        const mark = r === next ? '›' : ' ';
        const what = r.created ? '생성' : '수정';
        return `  ${mark} ${formatTime(r.at)}  ${what}  ${r.relative}  +${r.added} -${r.removed}  (${STATE_TEXT[state]})`;
      }),
    );
    io.print('info', ['이 세션의 파일 변경 (› = /undo 대상)', ...lines].join('\n'));
  },
};

const SERVER_USAGE = [
  '서버 연결 (OpenAI 호환: vLLM, Ollama, llama.cpp 등)',
  '  /server                       저장된 연결 고르기 (Enter로 목록 열기)',
  '  /server list                  저장된 연결 목록과 이 사용법',
  '  /server add                   입력 창에서 주소·이름·모델·API 키 환경 변수·context를 넣어 등록',
  '  /server add <주소> [이름] [model=모델] [key=환경변수] [context=토큰수]   한 줄로 등록',
  '    context= 는 서버가 context 길이를 알려 주지 않을 때(Ollama: ollama ps의 CONTEXT, llama.cpp: -c 값)',
  '  /server <이름>                 저장된 연결로 전환 (다음 실행의 기본값이 됨)',
  '  /server remove <이름>          연결 삭제',
  '  주소는 관리자 정책이 허용한 것만 등록됩니다. 예: /server add http://10.0.0.5:8000 사내vllm',
].join('\n');

function describeServer(s: ServerEntry): string {
  const tools = s.toolCalling ? '도구 O' : '도구 X';
  const ctx = s.contextTokens ? ` · context ${s.contextTokens.toLocaleString()}` : '';
  return `${s.server} · ${s.baseUrl} · ${s.model ?? '모델 미정'} · ${tools}${ctx}`;
}

const server: SlashCommand<AppContext> = {
  name: 'server',
  aliases: ['servers'],
  args: '[이름 | add <주소> | remove <이름>]',
  description: 'LLM 서버 연결 목록 / 추가 / 전환',
  whileBusy: true,
  complete: (prefix, ctx) => {
    if (!ctx.servers) return [];
    // "/server remove <name>": the saved connections to delete.
    const removing = /^(?:remove|rm) (\S*)$/.exec(prefix);
    if (removing) {
      const typed = removing[1] ?? '';
      return ctx.servers
        .list()
        .filter((s) => s.name.startsWith(typed))
        .map((s) => ({
          value: `remove ${s.name}`,
          label: s.current ? `${s.name} (현재)` : s.name,
          description: `삭제 · ${describeServer(s)}`,
        }));
    }
    if (prefix.includes(' ')) return [];
    const saved = ctx.servers
      .list()
      .filter((s) => s.name.startsWith(prefix))
      .map((s) => ({
        value: s.name,
        label: s.current ? `${s.name} (현재)` : s.name,
        description: s.denied ? `정책상 사용 불가: ${s.denied}` : describeServer(s),
      }));
    const extra = [
      {
        value: 'add',
        label: 'add',
        description: ctx.openForm
          ? '새 서버 등록 (입력 창에서 주소·모델 등 입력)'
          : '새 서버 등록 (주소를 이어서 입력)',
        next: ctx.openForm === null,
      },
      {
        value: 'remove',
        label: 'remove <이름>',
        description: '저장된 연결 삭제 (목록에서 고르기)',
        next: true,
      },
      { value: 'list', label: 'list', description: '저장된 연결 목록과 사용법' },
    ].filter((c) => c.value.startsWith(prefix));
    return [...saved, ...extra];
  },
  run: async (args, ctx, io) => {
    const servers = ctx.servers;
    if (!servers) {
      io.print('info', '이 실행에서는 서버를 바꿀 수 없습니다.');
      return;
    }
    const [sub = '', ...rest] = args.split(/\s+/).filter((t) => t !== '');
    try {
      if (sub === '' || sub === 'list') {
        const list = servers.list();
        const lines = list.map(
          (s) =>
            `  ${s.current ? '*' : ' '} ${s.name.padEnd(16)} ${s.denied ? `(정책상 사용 불가: ${s.denied}) ` : ''}${describeServer(s)}`,
        );
        io.print(
          'info',
          [
            list.length === 0 ? '저장된 연결이 없습니다.' : '저장된 연결',
            ...lines,
            '',
            SERVER_USAGE,
          ].join('\n'),
        );
        return;
      }
      if (sub === 'add' && rest.length === 0 && ctx.openForm) {
        ctx.openForm(serverAddForm(servers, () => ctx.reloadModels()));
        return;
      }
      if (sub === 'add') {
        const parsed = parseServerAdd(rest);
        if (!parsed.ok) {
          io.print('error', parsed.message);
          return;
        }
        io.print('info', `${parsed.url} 확인 중… (모델 목록, 도구 호출 지원 여부)`);
        const lines = await servers.add(parsed.url, parsed.options);
        ctx.reloadModels();
        io.print('info', lines.join('\n'));
        return;
      }
      if (sub === 'remove' || sub === 'rm') {
        const name = rest[0];
        if (!name) {
          io.print('error', '삭제할 연결 이름이 필요합니다.');
          return;
        }
        servers.remove(name);
        io.print('info', `연결을 삭제했습니다: ${name}`);
        return;
      }
      const summary = await servers.use(sub);
      ctx.reloadModels();
      io.print('info', summary);
      checkEffort(ctx, io);
    } catch (err) {
      io.print('error', err instanceof Error ? err.message : String(err));
    }
  },
};

function onOff(value: string): boolean | null {
  if (['on', '켜기', 'true', 'yes'].includes(value)) return true;
  if (['off', '끄기', 'false', 'no'].includes(value)) return false;
  return null;
}

function sandboxLines(v: SandboxView): string[] {
  if (!v.enabled) return ['명령 실행: 꺼짐 (관리자 정책 execution.shell)'];
  return [
    `명령 실행: ${v.label}${v.level ? ` (${v.level})` : ''}`,
    `  실행 위치 고르기: ${v.choices.map((c) => `${c.id}=${c.label}${c.id === v.isolation ? '*' : ''}`).join(', ') || '(없음)'}`,
    `  쓰기 허용 폴더: ${v.writable.join(', ') || '(없음)'}`,
    `  .git 쓰기: ${v.gitWritable ? '허용' : '읽기 전용'} · 홈 폴더: ${v.showHome ? '보임' : '숨김'} · 네트워크: ${v.network === 'deny-all' ? '차단' : '허용 목록'}`,
    ...(v.level === 'L0'
      ? ['  ⚠ 격리 없음: 명령이 이 PC의 사용자 권한으로 실행되고 파일·네트워크 제한이 없습니다.']
      : []),
  ];
}

const SANDBOX_USAGE = [
  '  /sandbox                   입력 창에서 실행 위치·쓰기 폴더·.git·홈·네트워크 바꾸기',
  '  /sandbox status            현재 설정과 이 사용법',
  '  /sandbox use <위치>        실행 위치 (wsl, linux, none - 관리자가 허용한 것만)',
  '  /sandbox write <폴더...>   쓰기 허용 폴더 (. = 작업 폴더 전체)',
  '  /sandbox git on|off        .git 쓰기 허용',
  '  /sandbox home on|off       홈 폴더 보이기',
  '  /sandbox net on|off        허용 목록 네트워크 (off = 모두 차단)',
  '  /sandbox check             격리 동작 확인',
  '  관리자 정책보다 넓힐 수는 없습니다. 바꾼 값은 사용자 설정에 저장됩니다.',
];

const SEARCH_STATE_TEXT = {
  on: '켜짐 - 모델이 웹을 검색하고 검색 결과·내가 준 주소의 페이지를 열 수 있음',
  off: '꺼짐 - 외부로 나가는 검색·페이지 열기 없음',
} as const;

const search: SlashCommand<AppContext> = {
  name: 'search',
  args: '[on|off]',
  description: '웹 검색 켜기·끄기 (켜지면 상태줄에 🌐)',
  complete: (prefix) =>
    (['on', 'off'] as const)
      .filter((v) => v.startsWith(prefix))
      .map((v) => ({ value: v, label: v, description: SEARCH_STATE_TEXT[v] })),
  run: (args, ctx, io) => {
    const state = ctx.agent.webSearch;
    if (state === 'unavailable') {
      io.print(
        'error',
        '관리자 정책에 웹 검색 서버가 없어 쓸 수 없습니다(web.search, ADR 0009). 도구 목록에 web_search·web_fetch도 있어야 합니다.',
      );
      return;
    }
    const arg = args.trim().toLowerCase();
    if (arg === '') {
      io.print('info', `웹 검색: ${SEARCH_STATE_TEXT[state]}  (/search on · /search off)`);
      return;
    }
    if (arg !== 'on' && arg !== 'off') {
      io.print('error', `알 수 없는 값입니다: ${args} (on, off)`);
      return;
    }
    const now = ctx.agent.setWebSearch(arg === 'on');
    io.print(
      'info',
      now === 'on'
        ? `웹 검색: ${SEARCH_STATE_TEXT.on}. 검색어는 외부 검색 서버로 전송됩니다.`
        : `웹 검색: ${SEARCH_STATE_TEXT.off}`,
    );
  },
};

const sandbox: SlashCommand<AppContext> = {
  name: 'sandbox',
  args: '[use|write|git|home|net|check|status] [값]',
  description: '명령 실행 위치·격리 범위 보기 / 바꾸기 (값 없이 = 입력 창)',
  whileBusy: (args) => ['', 'status'].includes(args.split(/\s+/)[0] ?? ''),
  runsBare: true,
  complete: (prefix, ctx) => {
    const v = ctx.sandbox?.view();
    if (!v?.enabled) return [];
    const items = [
      ...v.choices.map((c) => ({
        value: `use ${c.id}`,
        label: `use ${c.id}`,
        description: `${c.label} (${c.level})${c.id === v.isolation ? ' · 현재' : ''}`,
      })),
      {
        value: `git ${v.gitWritable ? 'off' : 'on'}`,
        label: `git ${v.gitWritable ? 'off' : 'on'}`,
        description: '.git 쓰기 허용 바꾸기',
      },
      {
        value: `home ${v.showHome ? 'off' : 'on'}`,
        label: `home ${v.showHome ? 'off' : 'on'}`,
        description: '홈 폴더 보이기 바꾸기',
      },
      {
        value: `net ${v.network === 'deny-all' ? 'on' : 'off'}`,
        label: `net ${v.network === 'deny-all' ? 'on' : 'off'}`,
        description: '허용 목록 네트워크 바꾸기',
      },
      { value: 'check', label: 'check', description: '격리 동작 확인' },
      { value: 'status', label: 'status', description: '현재 설정과 사용법' },
    ];
    return items.filter((i) => i.value.startsWith(prefix));
  },
  run: async (args, ctx, io) => {
    const port = ctx.sandbox;
    if (!port) {
      io.print('info', '이 실행에서는 명령 실행 설정을 쓸 수 없습니다.');
      return;
    }
    const words = args.split(/\s+/).filter((t) => t !== '');
    // No arguments: the settings in a dialog, when command execution is on at all.
    if (words.length === 0 && ctx.openForm && port.view().enabled) {
      ctx.openForm(sandboxForm(port));
      return;
    }
    const [sub = 'status', ...rest] = words;
    const show = (notes: string[] = []): void =>
      io.print('info', [...sandboxLines(port.view()), ...notes].join('\n'));
    try {
      switch (sub) {
        case 'status':
          io.print('info', [...sandboxLines(port.view()), '', ...SANDBOX_USAGE].join('\n'));
          return;
        case 'check':
          io.print('info', `격리 확인 중…`);
          io.print('info', await port.check());
          return;
        case 'use': {
          const id = rest[0] as Isolation | undefined;
          if (!id) {
            io.print('error', '실행 위치가 필요합니다. 예: /sandbox use wsl');
            return;
          }
          show(port.set({ isolation: id }));
          return;
        }
        case 'write':
          if (rest.length === 0) {
            io.print(
              'error',
              '폴더가 필요합니다. 예: /sandbox write src test  (. = 작업 폴더 전체)',
            );
            return;
          }
          show(port.set({ writable: rest }));
          return;
        case 'git':
        case 'home':
        case 'net': {
          const value = onOff(rest[0] ?? '');
          if (value === null) {
            io.print('error', `on 또는 off를 적으세요. 예: /sandbox ${sub} on`);
            return;
          }
          show(
            port.set(
              sub === 'git'
                ? { gitWritable: value }
                : sub === 'home'
                  ? { showHome: value }
                  : { network: value ? 'allowlist' : 'deny-all' },
            ),
          );
          return;
        }
        default:
          io.print('error', `알 수 없는 하위 명령입니다: ${sub}\n${SANDBOX_USAGE.join('\n')}`);
      }
    } catch (err) {
      io.print('error', err instanceof Error ? err.message : String(err));
    }
  },
};

const sessions: SlashCommand<AppContext> = {
  name: 'sessions',
  args: '[all]',
  description: '저장된 세션 목록',
  whileBusy: true,
  run: (args, ctx, io) => {
    if (!ctx.sessions) {
      io.print('info', '세션 저장이 꺼져 있습니다(정책·설정 또는 --ephemeral).');
      return;
    }
    const list = ctx.sessions.list(args === 'all');
    if (list.length === 0) {
      io.print('info', '저장된 세션이 없습니다.');
      return;
    }
    const lines = list.flatMap((s) => {
      const mark = s.id === ctx.sessions?.currentId ? '* ' : '  ';
      const head = `${mark}${formatTime(s.updatedAt)}  메시지 ${String(s.messageCount).padStart(3)}개  ${s.title}`;
      return s.preview && s.preview !== s.title
        ? [head, `      마지막 질문: ${s.preview}`]
        : [head];
    });
    io.print(
      'info',
      `세션 (이어가기: /resume 을 입력하고 목록에서 선택, 전체 목록은 Ctrl+R)\n${lines.join('\n')}`,
    );
  },
};

const resume: SlashCommand<AppContext> = {
  name: 'resume',
  args: '<세션>',
  description: '저장된 세션 이어가기',
  // Kept small: the latest sessions of this workspace, one row each. Ctrl+R shows all.
  complete: (prefix, ctx) =>
    (ctx.sessions?.list() ?? [])
      .filter(
        (s) => s.id.startsWith(prefix.toLowerCase()) || (prefix !== '' && s.title.includes(prefix)),
      )
      .slice(0, RESUME_POPUP_ITEMS)
      .map((s) => ({
        value: s.id,
        label: s.title,
        description: `${formatTime(s.updatedAt)} · 메시지 ${s.messageCount}개`,
      })),
  run: async (args, ctx, io) => {
    if (!ctx.sessions) {
      io.print('info', '세션 저장이 꺼져 있어 이어갈 수 없습니다.');
      return;
    }
    if (args === '') {
      io.print(
        'error',
        '/resume 뒤에 공백을 넣으면 이 작업 폴더의 최근 세션이 나옵니다. 전체 목록은 Ctrl+R.',
      );
      return;
    }
    let title: string;
    let messages: readonly ChatMessage[];
    try {
      const loaded = ctx.sessions.resume(args);
      title = loaded.summary.title;
      messages = loaded.messages;
    } catch (err) {
      io.print('error', err instanceof Error ? err.message : String(err));
      return;
    }
    // The chat comes from the session; the rest of the context from the project files.
    const files = await ctx.agent.refreshProject();
    ctx.resetScreen(messages, `이전 대화를 이어갑니다: ${title}\n${projectNote(files)}`);
  },
};

function usageText(u: ContextUsage): string {
  const percent = u.limit > 0 ? Math.round((u.used / u.limit) * 100) : 0;
  return `${percent}% (${compactCount(u.used)}/${compactCount(u.limit)}${u.unit === 'chars' ? '자' : ''})`;
}

const KEEP_GOING =
  '대화는 그대로입니다. context가 가득 차면 /save 로 작업 상태를 남긴 뒤 /new 로 새로 시작하세요(프로젝트 파일로 이어짐). 지난 대화는 /resume 으로 다시 열 수 있습니다.';

const compact: SlashCommand<AppContext> = {
  name: 'compact',
  args: '[남길 내용]',
  description: '이전 대화를 요약해 context 줄이기 (최근 요청 2개는 그대로, Esc로 취소)',
  run: async (args, ctx, io) => {
    const focus = args.trim();
    const result = await io.task('대화를 요약하는 중', (signal) =>
      ctx.agent.compact(signal, focus === '' ? undefined : focus),
    );
    switch (result.status) {
      case 'nothing':
        io.print('info', '요약할 이전 대화가 없습니다(최근 요청 2개는 그대로 둡니다).');
        return;
      case 'cancelled':
        io.print('info', `압축을 취소했습니다. ${KEEP_GOING}`);
        return;
      case 'failed':
        io.print(
          'error',
          `압축하지 못했습니다${result.error ? `: ${result.error.message}` : ''}. ${KEEP_GOING}`,
        );
        return;
      case 'compacted': {
        const previous = ctx.sessions?.continueInNew();
        const after = result.after ?? result.before;
        io.print(
          'info',
          [
            `대화를 압축했습니다: context ${usageText(result.before)} → ${usageText(after)} · 메시지 ${result.messagesBefore}개 → ${result.messagesAfter ?? 0}개`,
            ...(previous
              ? [
                  `압축 전 대화는 세션 ${previous.slice(0, 8)}에 그대로 있습니다(/resume ${previous.slice(0, 8)}).`,
                ]
              : []),
            '요약 내용은 대화의 첫 메시지로 남았습니다. /save 로 작업 상태를 파일에도 남길 수 있습니다.',
          ].join('\n'),
        );
        return;
      }
    }
  },
};

/** One line on the project files that go with every request (shown on /resume). */
export function projectNote(files: ProjectFiles): string {
  const parts = [
    ...(files.instructions ? [PROJECT_INSTRUCTIONS_FILE] : []),
    ...(files.status
      ? [`${PROJECT_STATUS_FILE}(${formatTime(files.status.modifiedAt)} 갱신)`]
      : []),
    ...(files.sessionCount > 0 ? [`세션 기록 ${files.sessionCount}개`] : []),
  ];
  return parts.length > 0
    ? `프로젝트 파일도 함께 읽습니다: ${parts.join(', ')}`
    : `프로젝트 파일이 없습니다. /init 으로 ${PROJECT_INSTRUCTIONS_FILE}, /save 로 작업 상태를 남길 수 있습니다.`;
}

/** Writing project files needs tools that read and write. */
function canWriteFiles(agent: Agent): boolean {
  const categories = agent.toolCategories;
  return categories.has('read') && categories.has('write');
}

const NEEDS_TOOLS =
  '파일을 읽고 쓰는 도구가 필요합니다. 도구 호출을 지원하는 모델·서버(/server, toolCalling)와 관리자 정책의 read_file·create_file·edit_file 허용을 확인하세요.';

const init: SlashCommand<AppContext> = {
  name: 'init',
  description: `프로젝트를 살펴보고 ${PROJECT_INSTRUCTIONS_FILE}(프로젝트 지침) 만들기·고치기`,
  run: async (_args, ctx, io) => {
    if (!canWriteFiles(ctx.agent)) {
      io.print('error', NEEDS_TOOLS);
      return;
    }
    const files = await ctx.agent.refreshProject();
    await io.ask(initPrompt(files.instructions !== null), '/init');
  },
};

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

const save: SlashCommand<AppContext> = {
  name: 'save',
  args: '[메모]',
  description: `작업 상태(${PROJECT_STATUS_FILE})와 이번 세션 기록(.blackbear/sessions) 남기기`,
  run: async (args, ctx, io) => {
    if (!canWriteFiles(ctx.agent)) {
      io.print('error', NEEDS_TOOLS);
      return;
    }
    if (ctx.agent.conversation.length === 0) {
      io.print('error', '정리할 대화가 없습니다. 작업을 한 뒤에 /save 하세요.');
      return;
    }
    const now = new Date();
    const date = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
    const time = `${pad2(now.getHours())}:${pad2(now.getMinutes())}`;
    const sessionId =
      ctx.sessions?.currentId?.slice(0, 8) ??
      `t${pad2(now.getHours())}${pad2(now.getMinutes())}${pad2(now.getSeconds())}`;
    const facts = {
      date,
      time,
      sessionId,
      model: ctx.agent.model,
      mode: MODE_LABEL[ctx.agent.mode],
      changes: ctx.agent.changes
        .list()
        .map((r) => `${r.relative} (${r.created ? '생성' : '수정'} +${r.added} -${r.removed})`),
      ...(args.trim() === '' ? {} : { note: args.trim() }),
    };
    io.print('info', `기록할 파일: ${PROJECT_STATUS_FILE}, ${sessionRecordPath(facts)}`);
    await io.ask(savePrompt(facts), args.trim() === '' ? '/save' : `/save ${args.trim()}`);
  },
};

export const EFFORT_TEXT: Record<EffortLevel | 'default', string> = {
  default: '서버 기본값 (보내지 않음)',
  none: '생각 끔',
  minimal: '최소',
  low: '빠르게, 짧게 생각',
  medium: '보통',
  high: '깊게 생각 (느림)',
  xhigh: '아주 깊게',
  max: '최대',
};

const EFFORT_SOURCE_TEXT: Record<EffortView['source'], string> = {
  connection: '연결 설정',
  preset: '알려진 모델 기본값',
  default: '일반 기본값',
};

function effortView(ctx: AppContext): EffortView {
  return (
    ctx.efforts?.current() ?? {
      model: ctx.agent.model,
      connection: null,
      spec: DEFAULT_EFFORTS,
      source: 'default',
    }
  );
}

export function effortSummary(spec: EffortSpec): string {
  const parts = [...spec.levels, ...(spec.numbers ? ['1~100'] : [])];
  return parts.length === 0 ? '추론 수준 없음' : parts.join(' · ');
}

/**
 * After a model or server switch: an effort the new model does not take is
 * dropped (back to the server default) rather than sent and refused.
 */
export function checkEffort(ctx: AppContext, io: CommandIo): void {
  const current = ctx.agent.reasoningEffort;
  if (current === undefined) return;
  const view = effortView(ctx);
  if (effortAllowed(current, view.spec)) return;
  ctx.agent.setReasoningEffort(undefined);
  io.print(
    'info',
    `${view.model}은(는) 추론 수준 ${current}을(를) 받지 않아 서버 기본값으로 돌렸습니다 (가능: ${effortSummary(view.spec)}).`,
  );
}

const effort: SlashCommand<AppContext> = {
  name: 'effort',
  // The earlier name, kept so typed habits keep working.
  aliases: ['level'],
  args: '[수준 | 1~100 | edit]',
  description: '추론 수준(effort) 보기 / 바꾸기, edit로 이 모델이 받는 수준 고치기',
  whileBusy: true,
  complete: (prefix, ctx) => {
    const view = effortView(ctx);
    const now = ctx.agent.reasoningEffort ?? 'default';
    const choices = [
      ...(['default', ...view.spec.levels] as const).map((l) => ({
        value: l,
        label: l,
        description: now === l ? `${EFFORT_TEXT[l]} · 현재` : EFFORT_TEXT[l],
      })),
      ...(view.spec.numbers
        ? [
            {
              value: '50',
              label: '1~100',
              description:
                typeof now === 'number'
                  ? `숫자로 지정 · 현재 ${now}`
                  : '숫자로 지정 (예: /effort 80)',
            },
          ]
        : []),
      {
        value: 'edit',
        label: 'edit',
        description: `이 모델이 받는 수준 고치기 (${effortSummary(view.spec)})`,
      },
    ];
    return choices.filter((c) => c.value.startsWith(prefix.toLowerCase()));
  },
  run: (args, ctx, io) => {
    const value = args.trim().toLowerCase();
    const view = effortView(ctx);
    if (value === '') {
      io.print(
        'info',
        [
          `추론 수준(effort): ${ctx.agent.reasoningEffort ?? 'default'}`,
          `${view.model}이(가) 받는 수준: ${effortSummary(view.spec)} (${EFFORT_SOURCE_TEXT[view.source]})`,
          ...(view.spec.note ? [`  ${view.spec.note}`] : []),
          '고치려면 /effort edit',
        ].join('\n'),
      );
      return;
    }
    if (value === 'edit') {
      ctx.openEffortEditor();
      return;
    }
    if (value === 'default') {
      ctx.agent.setReasoningEffort(undefined);
      io.print('info', `추론 수준(effort): ${EFFORT_TEXT.default}`);
      return;
    }
    const parsed = parseEffort(value);
    if (parsed === null) {
      io.print(
        'error',
        `알 수 없는 수준입니다: ${args} (${[...EFFORT_LEVELS, '1~100', 'default'].join(', ')})`,
      );
      return;
    }
    if (!effortAllowed(parsed, view.spec)) {
      io.print(
        'error',
        `${view.model}은(는) ${parsed}을(를) 받지 않습니다 (가능: ${effortSummary(view.spec)}). 모델이 받는데 목록에 없으면 /effort edit 로 추가하세요.`,
      );
      return;
    }
    ctx.agent.setReasoningEffort(parsed);
    const text = typeof parsed === 'number' ? `숫자 ${parsed}` : EFFORT_TEXT[parsed];
    io.print(
      'info',
      `추론 수준(effort): ${parsed} (${text})${view.spec.note ? `\n  ${view.spec.note}` : ''}`,
    );
  },
};

/** Mermaid blocks in the answers, oldest first. */
export function mermaidBlocks(messages: readonly ChatMessage[]): string[] {
  const blocks: string[] = [];
  for (const m of messages) {
    if (m.role !== 'assistant') continue;
    for (const match of m.content.matchAll(/```mermaid[^\S\n]*\n([\s\S]*?)```/gi)) {
      const body = (match[1] ?? '').trim();
      if (body !== '') blocks.push(body);
    }
  }
  return blocks;
}

/** Fenced code blocks of an answer, in order. */
export function codeBlocks(text: string): string[] {
  return [...text.matchAll(/```[^\n]*\n([\s\S]*?)```/g)].map((m) =>
    (m[1] ?? '').replace(/\n$/, ''),
  );
}

const copy: SlashCommand<AppContext> = {
  name: 'copy',
  args: '[번호 | code]',
  description: '마지막 답변(번호: 그 전 답변, code: 마지막 코드 블록)을 클립보드에 복사',
  whileBusy: true,
  complete: (prefix) =>
    [
      { value: '1', label: '1', description: '마지막 답변 (Markdown 원문)' },
      { value: '2', label: '2', description: '그 전 답변' },
      { value: 'code', label: 'code', description: '마지막 코드 블록' },
    ].filter((c) => c.value.startsWith(prefix.toLowerCase())),
  run: async (args, ctx, io) => {
    const answers = ctx.agent.conversation.messages
      .filter((m) => m.role === 'assistant' && m.content.trim() !== '')
      .map((m) => m.content.trim());
    if (answers.length === 0) {
      io.print('info', '복사할 답변이 없습니다.');
      return;
    }
    const value = args.trim().toLowerCase();
    let text: string | undefined;
    if (value === 'code') {
      text = answers
        .map((a) => codeBlocks(a).at(-1))
        .filter((c): c is string => c !== undefined)
        .at(-1);
      if (text === undefined) {
        io.print('info', '답변에 코드 블록이 없습니다.');
        return;
      }
    } else {
      const n = value === '' ? 1 : Number(value);
      if (!Number.isInteger(n) || n < 1 || n > answers.length) {
        io.print(
          'error',
          `1부터 ${answers.length} 사이의 번호이거나 code 입니다 (1 = 마지막 답변).`,
        );
        return;
      }
      text = answers[answers.length - n];
    }
    const ok = await ctx.copy(text ?? '');
    io.print(
      ok ? 'info' : 'error',
      ok
        ? `클립보드에 복사했습니다 (${Array.from(text ?? '').length}자)`
        : '클립보드에 복사하지 못했습니다.',
    );
  },
};

const diagram: SlashCommand<AppContext> = {
  name: 'diagram',
  args: '[번호]',
  description: '답변의 Mermaid 그림을 브라우저에서 보기 (빼면 마지막 그림)',
  whileBusy: true,
  run: async (args, ctx, io) => {
    const blocks = mermaidBlocks(ctx.agent.conversation.messages);
    if (blocks.length === 0) {
      io.print('info', '이 대화의 답변에 Mermaid 그림이 없습니다.');
      return;
    }
    // 1 = the latest, 2 = the one before, …
    const n = args.trim() === '' ? 1 : Number(args.trim());
    if (!Number.isInteger(n) || n < 1 || n > blocks.length) {
      io.print('error', `1부터 ${blocks.length} 사이의 번호입니다 (1 = 마지막 그림).`);
      return;
    }
    if (!ctx.diagram) {
      io.print('info', '이 환경에서는 그림을 열 수 없습니다(mermaid.js 없음).');
      return;
    }
    try {
      const path = await ctx.diagram.open(blocks[blocks.length - n] ?? '');
      io.print('info', `브라우저에서 엽니다: ${path}`);
    } catch (err) {
      io.print(
        'error',
        `그림을 열지 못했습니다: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  },
};

const markdown: SlashCommand<AppContext> = {
  name: 'markdown',
  // The earlier name, kept so typed habits keep working.
  aliases: ['raw'],
  args: '[on|off]',
  description: '답변을 서식(on) / Markdown 원문(off)으로 보기',
  whileBusy: true,
  complete: (prefix, ctx) => {
    const on = ctx.markdownOn();
    return [
      {
        value: 'on',
        label: 'on',
        description: `서식으로 보기 (제목·목록·표·코드)${on ? ' · 현재' : ''}`,
      },
      {
        value: 'off',
        label: 'off',
        description: `원문으로 보기 (Markdown 기호 그대로)${on ? '' : ' · 현재'}`,
      },
    ].filter((c) => c.value.startsWith(prefix.toLowerCase()));
  },
  run: (args, ctx, io) => {
    const value = args.trim().toLowerCase();
    if (value !== '' && value !== 'on' && value !== 'off') {
      io.print('error', `on 또는 off 입니다: ${args}`);
      return;
    }
    const want = value === '' ? !ctx.markdownOn() : value === 'on';
    if (want !== ctx.markdownOn()) ctx.toggleMarkdown();
    io.print(
      'info',
      want ? '답변을 서식(Markdown)으로 표시합니다.' : '답변을 원문으로 표시합니다.',
    );
  },
};

const alerts: SlashCommand<AppContext> = {
  name: 'alerts',
  description: '알림 목록 보기',
  whileBusy: true,
  run: (_args, ctx) => ctx.openAlerts(),
};

const CONFIG_USAGE = [
  '사용법: /config                 내 설정을 입력 창에서 바꾸기',
  '        /config show            내 설정·관리자 정책·적용 값을 표로 보기',
  '        /config <항목> <값>     내 설정 바꾸기 (default = 내 설정 지우고 관리자 값 사용)',
  '        /config policy          관리자 정책 전체(blackbear policy show와 같음)',
  '내 설정은 관리자 정책보다 좁게만 정할 수 있습니다.',
];

const config: SlashCommand<AppContext> = {
  name: 'config',
  aliases: ['settings'],
  args: '[항목 값 | policy]',
  description: '내 설정 보기·바꾸기, 관리자 정책 확인',
  whileBusy: true,
  runsBare: true,
  complete: (prefix, ctx) => {
    const port = ctx.config;
    if (!port) return [];
    const items = [
      ...port.settings().map((s) => ({
        value: `${s.key} `,
        label: s.key,
        description: `${s.label} · 지금 ${s.effective} (${s.values})`,
      })),
      { value: 'show', label: 'show', description: '내 설정과 관리자 정책 요약을 표로 보기' },
      { value: 'policy', label: 'policy', description: '관리자 정책 전체 보기' },
    ];
    return items.filter((i) => i.value.startsWith(prefix));
  },
  run: (args, ctx, io) => {
    const port = ctx.config;
    if (!port) {
      io.print('info', '이 실행에서는 설정을 바꿀 수 없습니다.');
      return;
    }
    const [key, ...rest] = args.split(/\s+/).filter((t) => t !== '');
    if (key === 'policy') {
      io.print('info', port.policyText());
      return;
    }
    // No arguments: the settings in a dialog (the table stays at /config show).
    if (key === undefined && ctx.openForm) {
      ctx.openForm(configForm(port));
      return;
    }
    if (key !== undefined && key !== 'show') {
      const value = rest.join(' ');
      if (value === '') {
        const s = port.settings().find((x) => x.key === key);
        io.print(
          s ? 'info' : 'error',
          s
            ? `${s.label}: 지금 ${s.effective} (내 설정 ${s.mine} · 관리자 ${s.admin})\n바꾸기: /config ${s.key} <${s.values}>`
            : `알 수 없는 항목입니다: ${key}\n${CONFIG_USAGE.join('\n')}`,
        );
        return;
      }
      try {
        io.print('info', port.set(key, value));
      } catch (err) {
        io.print('error', err instanceof Error ? err.message : String(err));
      }
      return;
    }
    const paths = port.paths();
    io.table(
      '내 설정 (바꿀 수 있음)',
      port.settings().map((s) => ({
        label: `${s.label} (${s.key})`,
        value: `적용 ${s.effective}\n내 설정 ${s.mine} · 관리자 ${s.admin}\n${s.applies} · /config ${s.key} <${s.values}>`,
      })),
    );
    io.table('관리자 정책 (바꿀 수 없음)', [
      ...port.adminRows(),
      { label: '전체 보기', value: '/config policy' },
    ]);
    io.print(
      'info',
      [`내 설정 파일: ${paths.user}`, `관리자 정책: ${paths.admin}`, '', ...CONFIG_USAGE].join(
        '\n',
      ),
    );
  },
};

const TASK_ICON: Readonly<Record<string, string>> = { queued: '…', running: '◐', completed: '✓' };

/** "변경 3개(복사본)" for a task that worked in a copy. */
function copyText(t: TaskView): string {
  if (!t.isolated) return '';
  if (t.outcome === 'applied') return '변경 합침';
  if (t.outcome === 'discarded') return '변경 버림';
  if (t.changes === undefined) return '복사본에서 작업';
  return t.changes.length === 0
    ? '변경 없음'
    : `복사본 변경 ${t.changes.length}개 (/task diff ${t.id})`;
}

function addTask(port: TaskPort, ctx: AppContext, io: CommandIo, text: string): void {
  let request = text;
  let isolated: boolean | undefined;
  const flag = /^--(here|copy)\s+/.exec(request);
  if (flag) {
    isolated = flag[1] === 'copy';
    request = request.slice(flag[0].length);
  }
  if (request.trim() === '') {
    io.print(
      'error',
      '사용법: /task add [--here|--copy] <요청>  예) /task add packages/tools 의 테스트 실패 원인 찾아 고쳐 줘',
    );
    return;
  }
  try {
    const t = port.add(request, ctx.agent.mode, isolated === undefined ? {} : { isolated });
    const where = t.isolated
      ? '작업 폴더의 복사본에서 진행하고, 끝나면 /task diff·/task apply 로 확인해 합칩니다'
      : '이 작업 폴더에서 바로 진행합니다';
    io.print(
      'info',
      `작업 #${t.id}을 줄 세웠습니다(${MODE_LABEL[t.mode]} 모드, ${where}). 승인 질문은 [작업 #${t.id}]를 붙여 이 화면에 옵니다. 진행: /task · 결과: /task show ${t.id}`,
    );
  } catch (err) {
    io.print('error', err instanceof Error ? err.message : String(err));
  }
}

/** `/task` (ADR 0025, 0026): whole requests running in conversations of their own. */
const task: SlashCommand<AppContext> = {
  name: 'task',
  aliases: ['tasks'],
  args: '[add <요청>|show|diff|apply|discard <번호>|cancel <번호|all>]',
  description: '백그라운드 작업: 요청을 따로 돌리고 이 대화는 계속 (값 없이 = 목록)',
  whileBusy: (args) => ['', 'list', 'add', 'show'].includes(args.split(/\s+/)[0] ?? ''),
  runsBare: true,
  complete: (prefix, ctx) => {
    const list = ctx.tasks?.list() ?? [];
    const open = (t: TaskView): boolean => t.status === 'queued' || t.status === 'running';
    const pending = (t: TaskView): boolean =>
      !open(t) && !t.outcome && (t.changes?.length ?? 0) > 0;
    const items = [
      { value: 'add ', label: 'add <요청>', description: '새 작업을 줄 세우기', next: true },
      ...list.map((t) => ({
        value: `show ${t.id}`,
        label: `show ${t.id}`,
        description: `${taskStatusText(t.status)} · ${t.title}`,
      })),
      ...list.filter(pending).flatMap((t) => [
        { value: `diff ${t.id}`, label: `diff ${t.id}`, description: `변경 보기 · ${t.title}` },
        {
          value: `apply ${t.id}`,
          label: `apply ${t.id}`,
          description: `작업 폴더에 합치기 · ${t.title}`,
        },
        {
          value: `discard ${t.id}`,
          label: `discard ${t.id}`,
          description: `변경 버리기 · ${t.title}`,
        },
      ]),
      ...list.filter(open).map((t) => ({
        value: `cancel ${t.id}`,
        label: `cancel ${t.id}`,
        description: `멈추기 · ${t.title}`,
      })),
    ];
    return items.filter((i) => i.value.startsWith(prefix));
  },
  run: async (args, ctx, io) => {
    const port = ctx.tasks;
    if (!port || port.maxParallel === 0) {
      io.print(
        'info',
        port
          ? '관리자 정책이 백그라운드 작업을 허용하지 않습니다(agent.tasks.maxParallel).'
          : '이 실행에서는 백그라운드 작업을 쓸 수 없습니다.',
      );
      return;
    }
    const [sub = '', ...rest] = args.trim().split(/\s+/);
    const restText = args.trim().slice(sub.length).trim();
    const byId = (text: string): TaskView | undefined => port.get(Number(text.replace(/^#/, '')));
    const fail = (err: unknown): void =>
      io.print('error', err instanceof Error ? err.message : String(err));
    if (sub === '' || sub === 'list') {
      const list = port.list();
      if (list.length === 0) {
        io.print(
          'info',
          `백그라운드 작업이 없습니다. /task add <요청> 으로 더하면 이 대화와 따로 진행됩니다(동시 ${port.maxParallel}개).`,
        );
        return;
      }
      io.table(
        `백그라운드 작업 (동시 ${port.maxParallel}개)`,
        list.map((t) => ({
          label: `${TASK_ICON[t.status] ?? '✗'} #${t.id} ${taskStatusText(t.status)}`,
          value: [
            t.title,
            t.status === 'running' ? `호출 ${t.iteration}${t.step ? ` · ${t.step}` : ''}` : '',
            !t.isolated && t.files > 0 ? `파일 ${t.files}개 변경` : '',
            copyText(t),
          ]
            .filter((s) => s !== '')
            .join(' · '),
        })),
      );
      return;
    }
    if (sub === 'add') {
      addTask(port, ctx, io, restText);
      return;
    }
    const t = byId(rest[0] ?? '');
    if (['show', 'diff', 'apply', 'discard', 'cancel'].includes(sub) && rest[0] !== 'all' && !t) {
      io.print('error', `작업이 없습니다: ${rest[0] ?? ''} (/task 로 목록)`);
      return;
    }
    if (sub === 'show' && t) {
      io.print(
        'info',
        `작업 #${t.id} · ${taskStatusText(t.status)} · ${MODE_LABEL[t.mode]} · 호출 ${t.iteration}${copyText(t) ? ` · ${copyText(t)}` : t.files > 0 ? ` · 파일 ${t.files}개 변경` : ''}${t.sessionId ? ` · 대화 이어 보기: /resume ${t.sessionId.slice(0, 8)}` : ''}\n요청: ${t.title}${t.error ? `\n멈춘 이유: ${t.error}` : ''}`,
      );
      if (t.answer && t.answer.trim() !== '') io.print('assistant', t.answer);
      else if (t.status === 'running' || t.status === 'queued')
        io.print('info', '아직 답이 없습니다.');
      return;
    }
    if (sub === 'diff' && t) {
      try {
        const d = await port.diff(t.id);
        if (d.files.length === 0 && d.conflicts.length === 0 && d.skipped.length === 0) {
          io.print('info', `작업 #${t.id}에는 합칠 변경이 없습니다.`);
          return;
        }
        for (const f of d.files) {
          const title = `${f.created ? '새 파일' : '수정'} ${f.path} (+${f.added} -${f.removed})`;
          if (io.diff) io.diff(title, f.lines);
          else io.print('info', [title, ...f.lines].join('\n'));
        }
        for (const c of d.conflicts) {
          io.print('error', `충돌: ${c} - 작업 폴더에서 그사이 바뀌어 합치지 않습니다`);
        }
        for (const s of d.skipped) io.print('info', `적용 안 함: ${s.path} - ${s.reason}`);
        io.print(
          'info',
          `합치기: /task apply ${t.id} (승인 후 파일마다 /undo 가능) · 버리기: /task discard ${t.id}`,
        );
      } catch (err) {
        fail(err);
      }
      return;
    }
    if (sub === 'apply' && t) {
      try {
        const lines = await io.task(`작업 #${t.id} 변경 합치는 중`, (signal) =>
          port.apply(t.id, signal),
        );
        io.print('info', lines.join('\n'));
      } catch (err) {
        fail(err);
      }
      return;
    }
    if (sub === 'discard' && t) {
      try {
        await port.discard(t.id);
        io.print('info', `작업 #${t.id}의 복사본과 변경을 버렸습니다.`);
      } catch (err) {
        fail(err);
      }
      return;
    }
    if (sub === 'cancel') {
      if (rest[0] === 'all') {
        const open = port.list().filter((x) => x.status === 'queued' || x.status === 'running');
        for (const x of open) port.cancel(x.id);
        io.print('info', `작업 ${open.length}개를 멈췄습니다.`);
        return;
      }
      if (!t) return;
      io.print(
        port.cancel(t.id) ? 'info' : 'error',
        `작업 #${t.id}: ${port.get(t.id)?.status === 'cancelled' ? '줄에서 뺐습니다' : '멈추는 중'}`,
      );
      return;
    }
    // Anything else is the request itself: "/task 무엇을 해 줘".
    addTask(port, ctx, io, args.trim());
  },
};

const status: SlashCommand<AppContext> = {
  name: 'status',
  description: '모델·서버·정책·세션 상태',
  whileBusy: true,
  run: (_args, ctx, io) => io.table('상태', ctx.statusRows()),
};

const SKILL_SOURCE_LABEL: Readonly<Record<string, string>> = {
  admin: '회사',
  user: '내',
  project: '프로젝트',
};

/** `/skill` (ADR 0029): the skills the model can read, or a request with one of them. */
const skill: SlashCommand<AppContext> = {
  name: 'skill',
  aliases: ['skills'],
  args: '[이름 [요청] | add <주소> | update [이름] | remove <이름> | sources]',
  description: '스킬 목록, 스킬을 골라 요청, 주소에서 스킬 받기·다시 받기·지우기',
  whileBusy: (args) => ['', 'sources'].includes(args.split(/\s+/)[0] ?? ''),
  runsBare: true,
  complete: (prefix, ctx) =>
    ctx.agent.skills
      .map((s) => ({
        value: `${s.name} `,
        label: s.name,
        description: `${SKILL_SOURCE_LABEL[s.source] ?? s.source} · ${s.description}`,
        next: true,
      }))
      .filter((i) => i.value.startsWith(prefix)),
  run: async (args, ctx, io) => {
    const [verb, target, extra] = args.trim().split(/\s+/);
    if (verb === 'add' || verb === 'update' || verb === 'remove' || verb === 'sources') {
      const port = ctx.skillSources;
      if (!port) {
        io.print('info', '이 실행에서는 스킬을 받을 수 없습니다.');
        return;
      }
      try {
        if (verb === 'sources') io.print('info', port.sources());
        else if (verb === 'remove') {
          if (!target) throw new Error('사용법: /skill remove <이름>');
          io.print('info', await port.remove(target));
        } else if (verb === 'update') {
          io.print('info', await io.task('스킬을 다시 받는 중', () => port.update(target)));
        } else {
          if (!target) throw new Error('사용법: /skill add <http(s) 주소>');
          const confirmed = extra === 'yes';
          io.print('info', await io.task('스킬을 받는 중', () => port.add(target, confirmed)));
        }
        await ctx.agent.refreshProject();
      } catch (err) {
        io.print('error', err instanceof Error ? err.message : String(err));
      }
      return;
    }
    // Picked up fresh: a skill added just now shows without restarting.
    await ctx.agent.refreshProject();
    const skills = ctx.agent.skills;
    const [name = '', ...rest] = args.trim().split(/\s+/);
    if (name === '') {
      if (skills.length === 0) {
        io.print(
          'info',
          '쓸 수 있는 스킬이 없습니다. ~/.blackbear/skills/<이름>/SKILL.md 로 만들거나 관리자가 배포한 스킬을 쓰세요(관리자 정책 skills.sources).',
        );
        return;
      }
      io.table(
        `스킬 ${skills.length}개 (모델이 요청에 맞으면 스스로 읽음 · /skill <이름> <요청> 으로 직접 고르기)`,
        skills.map((s) => ({
          label: `${s.name} (${SKILL_SOURCE_LABEL[s.source] ?? s.source})`,
          value: s.description,
        })),
      );
      return;
    }
    const found = skills.find((s) => s.name === name);
    if (!found) {
      io.print('error', `스킬이 없습니다: ${name} (/skill 로 목록)`);
      return;
    }
    const request = args.trim().slice(name.length).trim();
    const text =
      rest.length > 0
        ? request
        : '이 스킬로 할 수 있는 일을 짧게 알려 주고 무엇을 할지 물어봐 주세요.';
    await io.ask(
      `use_skill 도구로 "${found.name}" 스킬을 먼저 읽고 그 지시를 따라 다음 요청을 처리하세요.\n\n${text}`,
      `/skill ${args.trim()}`,
    );
  },
};

/** `/terminal-setup`: Shift+Enter as a line break in Windows Terminal / VS Code. */
const terminalSetup: SlashCommand<AppContext> = {
  name: 'terminal-setup',
  args: '[apply]',
  description: 'Shift+Enter로 줄바꿈하도록 터미널 설정 (Windows Terminal, VS Code)',
  whileBusy: true,
  runsBare: true,
  complete: (prefix) =>
    [
      { value: 'apply', label: 'apply', description: '키 설정을 터미널 설정 파일에 넣기(백업함)' },
    ].filter((i) => i.value.startsWith(prefix)),
  run: async (args, ctx, io) => {
    const port = ctx.terminalSetup;
    if (!port) {
      io.print('info', '이 실행에서는 터미널 설정을 바꿀 수 없습니다.');
      return;
    }
    try {
      const p = args.trim() === 'apply' ? await port.apply() : await port.plan();
      const where = p.path ? `\n설정 파일: ${p.path}` : '';
      const hand = p.snippet.length > 0 ? `\n${p.snippet.join('\n')}` : '';
      switch (p.status) {
        case 'done':
          io.print('info', `${p.terminal}: Shift+Enter 줄바꿈이 이미 설정되어 있습니다.${where}`);
          return;
        case 'applied':
          io.print(
            'info',
            `${p.terminal}: Shift+Enter를 줄바꿈으로 설정했습니다.${where}${p.backup ? `\n원래 파일: ${p.backup}` : ''}\n${p.terminal === 'VS Code' ? '바로 적용됩니다.' : '터미널이 설정을 다시 읽으면(보통 바로) 적용됩니다.'} 같은 터미널의 다른 프로그램에서는 Shift+Enter가 Ctrl+J처럼 동작합니다(되돌리려면 원래 파일로).`,
          );
          return;
        case 'ready':
          io.print(
            'info',
            `${p.terminal}: Shift+Enter가 지금은 Enter와 같은 신호라 줄바꿈이 되지 않습니다. /terminal-setup apply 로 키 설정을 넣습니다(원래 파일은 백업).${where}\n넣는 내용:${hand}`,
          );
          return;
        default:
          io.print('info', `${p.terminal}: ${p.note ?? ''}${where}${hand}`);
      }
    } catch (err) {
      io.print('error', `터미널 설정 실패: ${err instanceof Error ? err.message : String(err)}`);
    }
  },
};

/** Runs a maintenance step and prints its result or why it failed. */
function maintain(ctx: AppContext, io: CommandIo, step: (port: MaintenancePort) => string): void {
  const port = ctx.maintenance;
  if (!port) {
    io.print('info', '이 실행에서는 쓸 수 없습니다.');
    return;
  }
  try {
    io.print('info', step(port));
  } catch (err) {
    io.print('error', err instanceof Error ? err.message : String(err));
  }
}

const personal: SlashCommand<AppContext> = {
  name: 'personal',
  args: '[on|off]',
  description: '개인 모드: 회사 정책이 없는 PC에서 사용자가 정책을 정함(책임도 사용자)',
  whileBusy: true,
  runsBare: true,
  complete: (prefix) =>
    [
      { value: 'on', label: 'on', description: '개인 모드 켜기(다시 시작하면 적용)' },
      { value: 'off', label: 'off', description: '개인 모드 끄기(정책 파일은 남김)' },
    ].filter((i) => i.value.startsWith(prefix)),
  run: (args, ctx, io) => {
    const a = args.trim();
    if (a !== '' && a !== 'on' && a !== 'off' && a !== 'status') {
      io.print('error', '사용법: /personal [on|off]');
      return;
    }
    maintain(ctx, io, (port) => port.personal(a === '' ? 'status' : a));
  },
};

const backup: SlashCommand<AppContext> = {
  name: 'backup',
  args: '[list]',
  description: '사용자 설정·정책 폴더 백업 (list: 백업 목록)',
  whileBusy: true,
  runsBare: true,
  complete: (prefix) =>
    [{ value: 'list', label: 'list', description: '백업 목록' }].filter((i) =>
      i.value.startsWith(prefix),
    ),
  run: (args, ctx, io) =>
    maintain(ctx, io, (port) => (args.trim() === 'list' ? port.backups() : port.backup())),
};

const restore: SlashCommand<AppContext> = {
  name: 'restore',
  args: '<번호|파일>',
  description: '백업한 설정·정책으로 되돌리기(지금 상태는 먼저 백업)',
  runsBare: true,
  run: (args, ctx, io) => {
    const which = args.trim();
    maintain(ctx, io, (port) => (which === '' ? port.backups() : port.restore(which)));
  },
};

const MCP_CATEGORY_TEXT: Readonly<Record<string, string>> = {
  read: '읽기',
  write: '파일 쓰기',
  execute: '명령 실행과 같게',
  network: '웹과 같게',
};

/** MCP servers of the session (`/mcp`, ADR 0035, 0037). */
export interface McpPort {
  status(): McpServerStatus[];
  /** Connects again: one server, or every one that is not connected. */
  reconnect(name?: string): Promise<McpServerStatus[]>;
  prompts(
    signal: AbortSignal,
    server?: string,
  ): Promise<{ server: string; prompts: McpPromptInfo[]; error: string | null }[]>;
  promptText(
    server: string,
    prompt: string,
    args: Record<string, string>,
    signal: AbortSignal,
  ): Promise<string>;
}

function mcpTable(io: CommandIo, servers: readonly McpServerStatus[]): void {
  io.table(
    'MCP 서버',
    servers.map((s) => ({
      label: s.name,
      value: [
        `${s.kind === 'stdio' ? '이 PC의 프로세스(격리 없음): ' : ''}${s.url}${s.description ? ` · ${s.description}` : ''}`,
        `승인: ${MCP_CATEGORY_TEXT[s.category] ?? s.category} (모드대로)`,
        s.error
          ? `연결 안 됨: ${s.error} (/mcp reconnect ${s.name})`
          : s.tools.length > 0
            ? `도구 ${s.tools.length}개: ${s.tools.join(', ')}`
            : '도구 없음',
        ...(s.error === null && (s.resources || s.prompts)
          ? [
              [
                s.resources ? '자료(resources): 모델이 읽을 수 있음' : '',
                s.prompts ? `프롬프트: /mcp prompts ${s.name}` : '',
              ]
                .filter(Boolean)
                .join(' · '),
            ]
          : []),
      ].join('\n'),
    })),
  );
}

/** "a=1 b='두 단어'" → { a: "1", b: "두 단어" }. */
export function parsePromptArgs(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /([A-Za-z_][\w-]*)=("([^"]*)"|'([^']*)'|(\S+))/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    out[m[1] ?? ''] = m[3] ?? m[4] ?? m[5] ?? '';
  }
  return out;
}

const MCP_USAGE = [
  '/mcp                       서버·도구 목록',
  '/mcp reconnect [서버]      다시 연결(없으면 연결 안 된 서버 모두)',
  '/mcp prompts [서버]        서버의 프롬프트 목록',
  '/mcp prompt <서버> <이름> [인자=값 ...]   프롬프트를 받아 질문으로 보냄',
].join('\n');

const mcp: SlashCommand<AppContext> = {
  name: 'mcp',
  args: '[reconnect|prompts|prompt]',
  description: 'MCP 서버·도구 목록, 다시 연결, 서버의 프롬프트(관리자 정책 mcp.servers)',
  whileBusy: (args) => ['', 'status', 'prompts'].includes(args.split(/\s+/)[0] ?? ''),
  runsBare: true,
  complete: (prefix) =>
    [
      { value: 'reconnect', label: 'reconnect', description: '연결 안 된 서버에 다시 연결' },
      { value: 'prompts', label: 'prompts', description: '서버의 프롬프트 목록' },
      { value: 'prompt ', label: 'prompt', description: '프롬프트를 받아 질문으로 보내기' },
    ].filter((i) => i.value.startsWith(prefix)),
  run: async (args, ctx, io) => {
    const port = ctx.mcp;
    if (!port || port.status().length === 0) {
      io.print(
        'info',
        '쓸 수 있는 MCP 서버가 없습니다. 관리자 정책의 mcp.servers에 서버가 있어야 합니다.',
      );
      return;
    }
    const [sub, ...rest] = args.trim().split(/\s+/).filter(Boolean);
    try {
      if (sub === undefined) {
        mcpTable(io, port.status());
        io.print('info', `모델에는 mcp__<서버>__<도구> 이름으로 보입니다.\n${MCP_USAGE}`);
        return;
      }
      if (sub === 'reconnect') {
        const status = await io.task('MCP 서버에 다시 연결하는 중', () => port.reconnect(rest[0]));
        mcpTable(io, status);
        return;
      }
      if (sub === 'prompts') {
        const lists = await io.task('MCP 프롬프트 목록을 받는 중', (signal) =>
          port.prompts(signal, rest[0]),
        );
        if (lists.length === 0) {
          io.print('info', '프롬프트를 주는 서버가 없습니다.');
          return;
        }
        io.table(
          'MCP 프롬프트',
          lists.flatMap((l) =>
            l.error
              ? [{ label: l.server, value: `받지 못함: ${l.error}` }]
              : l.prompts.length === 0
                ? [{ label: l.server, value: '없음' }]
                : l.prompts.map((p) => ({
                    label: `${l.server} ${p.name}`,
                    value: [
                      p.description,
                      p.arguments.length > 0
                        ? `인자: ${p.arguments.map((a) => `${a.name}${a.required ? '(필수)' : ''}`).join(', ')}`
                        : '',
                    ]
                      .filter(Boolean)
                      .join('\n'),
                  })),
          ),
        );
        io.print('info', '쓰기: /mcp prompt <서버> <이름> [인자=값 ...]');
        return;
      }
      if (sub === 'prompt') {
        const [server, name] = rest;
        if (!server || !name) {
          io.print('error', `사용법: ${MCP_USAGE.split('\n')[3] ?? ''}`);
          return;
        }
        const given = parsePromptArgs(rest.slice(2).join(' '));
        const text = await io.task(`MCP 프롬프트 ${name}을(를) 받는 중`, (signal) =>
          port.promptText(server, name, given, signal),
        );
        if (text === '') {
          io.print('info', '프롬프트가 비어 있습니다.');
          return;
        }
        await io.ask(text, `/mcp prompt ${server} ${name}`);
        return;
      }
      io.print('error', `알 수 없는 하위 명령입니다: ${sub}\n${MCP_USAGE}`);
    } catch (err) {
      io.print('error', err instanceof Error ? err.message : String(err));
    }
  },
};

const exit: SlashCommand<AppContext> = {
  name: 'exit',
  aliases: ['quit'],
  description: '종료',
  run: (_args, _ctx, io) => io.exit(),
};

const registry = new CommandRegistry<AppContext>([
  help,
  status,
  newConversation,
  model,
  server,
  mode,
  init,
  save,
  compact,
  task,
  sandbox,
  config,
  search,
  undo,
  changes,
  effort,
  sessions,
  resume,
  markdown,
  copy,
  diagram,
  alerts,
  skill,
  terminalSetup,
  personal,
  backup,
  restore,
  mcp,
  exit,
]);

export function builtinCommands(): CommandRegistry<AppContext> {
  return registry;
}
