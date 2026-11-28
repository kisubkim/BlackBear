// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { createHash, randomBytes } from 'node:crypto';
import { mkdir, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve } from 'node:path';
import {
  BlackbearError,
  ErrorCode,
  maskSecrets,
  newOperationId,
  toBlackbearError,
  withDeadline,
} from '@blackbear/shared';
import type { DeadlineSignal } from '@blackbear/shared';
import { Logger } from '@blackbear/telemetry';
import {
  APPROVAL_DENY_TEXT,
  ApprovalEngine,
  HARD_MAX_ITERATIONS,
  NON_INTERACTIVE_APPROVALS,
  SensitivePathMatcher,
  auditPathHash,
  crossesResearch,
  describeMode,
  effectiveMode,
  fallbackProfile,
  isDocumentPath,
  isResearch,
  lowerLimit,
  modelProfileFor,
  recordAudit,
  selectableModes,
} from '@blackbear/policy';
import type {
  AgentMode,
  ApprovalAnswer,
  ApprovalPort,
  EffectivePolicy,
  ModelProfile,
  ToolCategory,
  ToolContextScope,
  ToolDenyReason,
} from '@blackbear/policy';
import { ContextManager, estimateToolSpecTokens } from './context/context-manager.js';
import { Conversation, charSize } from './context/conversation.js';
import { SUBAGENT_SYSTEM, SUBAGENT_WRITE_SYSTEM, createDelegator } from './delegate.js';
import { withCompanyPrompt } from './system-prompt.js';
import type { SubagentOutcome } from './delegate.js';
import type { EventDispatcher, ToolDeniedReason, TurnStatus } from './events.js';
import type {
  LlmProvider,
  ReasoningEffort,
  ToolCall,
  ToolSpec,
  Usage,
  ImageAttachment,
} from '@blackbear/providers';
import {
  ChangeJournal,
  NO_PROJECT_FILES,
  ToolRegistry,
  createWorkcopy,
  ensureProjectDirIgnored,
  inProjectDir,
  isProjectFilePath,
  planApply,
  rememberUrls,
  skillsSection,
  removeWorkcopy,
  workcopyChanges,
} from '@blackbear/tools';
import type {
  ChangeRecord,
  ChangeSetPort,
  DelegatePort,
  DelegateTask,
  ExecRunner,
  PreparedCall,
  ProjectFiles,
  Tool,
  ToolContext,
  UserQuestionPort,
  WebAccess,
  SkillInfo,
  Workcopy,
  WorkcopyChange,
} from '@blackbear/tools';
import { MODE_INSTRUCTIONS } from './modes.js';
import { projectSection } from './project.js';
import {
  COMPACT_KEEP_TURNS,
  COMPACT_SYSTEM,
  SUMMARY_MARK,
  compactPrompt,
  compactSplit,
  compactTranscript,
  compactedHistory,
} from './compact.js';

export interface AgentOptions {
  provider: LlmProvider;
  model: string;
  /** Requested mode; lowered to what the admin policy and model profile allow. */
  mode?: AgentMode;
  tools: ToolRegistry;
  /** File changes of the session (backups, undo); defaults to one kept in memory. */
  changes?: ChangeJournal;
  /** Where run_command runs (ADR 0006); without one the tool is not offered. */
  exec?: ExecRunner | null;
  /** Web search and page fetching (ADR 0009); null or omitted = not configured. */
  web?: WebAccess | null;
  /** Whether web search starts on (`/search` switches it). */
  webSearch?: boolean;
  /** Reads the project files (ADR 0008) before every turn; omitted = none. */
  projectFiles?: () => Promise<ProjectFiles>;
  /** Skills of the allowed folders (ADR 0029), read again with the project files. */
  skills?: () => Promise<SkillInfo[]>;
  policy: EffectivePolicy;
  /** Where approval questions go; defaults to refusing them (non-interactive). */
  approvals?: ApprovalPort;
  /** Where ask_user questions go (ADR 0019); without it the tool is not offered. */
  questions?: UserQuestionPort;
  events: EventDispatcher;
  logger?: Logger;
  /**
   * Extra limit from the caller (tests); the effective limit comes from the
   * policy (admin, lowered by the user's setting), the model profile and
   * HARD_MAX_ITERATIONS. One iteration = one model call.
   */
  maxIterations?: number | undefined;
  /** Wall-clock limit for a whole turn, including tool calls. */
  turnTimeoutMs: number;
  /** Character budget used when the server context window is unknown. */
  maxContextChars: number;
  /** Server context window in tokens; enables token budgeting. */
  contextTokens?: number | undefined;
  workspaceRoot: string;
  /**
   * Research mode's folder (absolute, inside `workspaceRoot`; ADR 0021 §8).
   * Without it, or without web access, research mode cannot be chosen.
   */
  researchDir?: string | undefined;
  temperature?: number | undefined;
  maxTokens?: number | undefined;
  /** Reasoning effort; omitted = the server's default (nothing is sent). */
  reasoningEffort?: ReasoningEffort | undefined;
  /** Set on a sub-agent (ADR 0024): it cannot delegate again. */
  subagent?: boolean;
  /** Where writing sub-agents get their work copies (ADR 0026); omitted = they only read. */
  workcopyDir?: string | undefined;
}

/** Result of `Agent.compact`; on anything but "compacted" the conversation is unchanged. */
export interface CompactResult {
  status: 'compacted' | 'nothing' | 'cancelled' | 'failed';
  before: ContextUsage;
  after?: ContextUsage;
  messagesBefore: number;
  messagesAfter?: number;
  error?: BlackbearError;
}

/** Context fill level for display (see Agent.contextUsage). */
export interface ContextUsage {
  /** Tokens when the server's context window is configured, otherwise characters. */
  unit: 'tokens' | 'chars';
  used: number;
  limit: number;
  /** Oldest messages that no longer fit and would be left out of the next request. */
  droppedMessages: number;
}

export interface TurnResult {
  opId: string;
  status: TurnStatus;
  iterations: number;
  /** Text of the last assistant message (possibly partial when cancelled). */
  text: string;
  error?: BlackbearError;
  usage?: Usage;
}

const CANCELLED_MARKER = '[사용자가 응답을 중단했습니다]';

/**
 * Minimal agent loop: call the model, run any requested tools (after an
 * explicit policy check), feed the results back, and repeat until the model
 * answers without tool calls or a limit is hit.
 *
 * The loop never executes shell commands: no such tool exists yet and the
 * policy refuses any tool declaring `shell.exec`.
 *
 * Model and mode can change between turns (`/model`, `/mode`); each turn reads
 * the model's security profile afresh. Callers must check `isModelAllowed`
 * before `setModel`; a model without a profile gets the no-tools fallback.
 */
export class Agent {
  private readonly logger: Logger;
  private contextManager: ContextManager;
  private provider: LlmProvider;
  private contextTokens: number | undefined;
  private currentModel: string;
  private requestedMode: AgentMode;
  /** A turn is running: model, mode and server changes wait for its end (ADR 0043). */
  private turnActive = false;
  private pending: {
    connection?: { provider: LlmProvider; model: string; contextTokens: number | undefined };
    model?: string;
    mode?: AgentMode;
  } = {};
  private readonly journal: ChangeJournal;
  private execRunner: ExecRunner | null;
  private project: ProjectFiles = NO_PROJECT_FILES;
  /** Skills read with the project files; project skills are left out in research mode. */
  private skillList: SkillInfo[] = [];
  private webOn: boolean;
  private effort: ReasoningEffort | undefined;
  private readonly approvals: ApprovalEngine;
  /** The approval port itself (time limit paused while waiting), for host questions. */
  private readonly approvalPort: ApprovalPort;
  /** host:port pairs a person allowed commands to reach for this session (ADR 0021 §3). */
  private readonly hostGrants = new Set<string>();
  /** ask_user and continue questions; their wait does not count against the turn time limit. */
  private readonly questions: UserQuestionPort | undefined;
  /** The running turn's time limit, paused while a person is being asked something. */
  private deadline: DeadlineSignal | undefined;
  /** Token use of the running turn; sub-agents add theirs to it. */
  private turnUsage: Usage | undefined;
  /** Writing sub-agents' changes waiting for apply_changes (ADR 0026). */
  private readonly changeSets = new Map<string, { copy: Workcopy; changes: WorkcopyChange[] }>();
  private changeSetSeq = 0;
  private readonly files: SensitivePathMatcher;

  constructor(
    readonly conversation: Conversation,
    private readonly options: AgentOptions,
  ) {
    this.logger = options.logger ?? Logger.silent();
    this.provider = options.provider;
    this.contextTokens = options.contextTokens;
    this.currentModel = options.model;
    this.requestedMode = options.mode ?? 'plan';
    this.journal = options.changes ?? new ChangeJournal();
    this.execRunner = options.exec ?? null;
    this.webOn = (options.webSearch ?? false) && options.web != null;
    this.effort = options.reasoningEffort;
    const approvals = options.approvals ?? NON_INTERACTIVE_APPROVALS;
    this.approvalPort = {
      interactive: approvals.interactive,
      request: (request, signal) => this.waitForPerson(() => approvals.request(request, signal)),
    };
    this.approvals = new ApprovalEngine(options.policy.approval, this.approvalPort);
    const questions = options.questions;
    this.questions = questions
      ? { ask: (q, signal) => this.waitForPerson(() => questions.ask(q, signal)) }
      : undefined;
    this.files = new SensitivePathMatcher(options.policy.files.deny);
    this.contextManager = this.newContextManager();
  }

  private newContextManager(): ContextManager {
    return new ContextManager({
      maxChars: this.options.maxContextChars,
      contextTokens: this.contextTokens,
      reserveOutputTokens: this.options.maxTokens,
    });
  }

  /** Budgets and calibrates the messages sent to the model. */
  get context(): ContextManager {
    return this.contextManager;
  }

  /** The LLM server in use. */
  get llm(): LlmProvider {
    return this.provider;
  }

  /**
   * Switches to another LLM server (`/server`). The conversation is kept; the
   * token estimate starts calibrating afresh for the new server. Callers check
   * the endpoint and model against the policy first.
   */
  setConnection(provider: LlmProvider, model: string, contextTokens: number | undefined): void {
    if (this.turnActive) {
      this.pending.connection = { provider, model, contextTokens };
      delete this.pending.model;
      return;
    }
    this.provider = provider;
    this.currentModel = model;
    this.contextTokens = contextTokens;
    this.contextManager = this.newContextManager();
  }

  get model(): string {
    return this.currentModel;
  }

  setModel(model: string): void {
    if (this.turnActive) {
      if (this.pending.connection) this.pending.connection.model = model;
      else this.pending.model = model;
      return;
    }
    this.currentModel = model;
  }

  /** A turn is running; changes of model, mode and server wait for its end. */
  get busy(): boolean {
    return this.turnActive;
  }

  /** What waits for the running turn to end (ADR 0043), for the screen. */
  get pendingChanges(): { model?: string; mode?: AgentMode; server?: string } {
    const model = this.pending.connection?.model ?? this.pending.model;
    return {
      ...(model !== undefined ? { model } : {}),
      ...(this.pending.mode !== undefined ? { mode: this.modeAfterTurn(this.pending.mode) } : {}),
      ...(this.pending.connection ? { server: this.pending.connection.provider.label } : {}),
    };
  }

  /** The mode `mode` will be once the pending model (if any) is in use. */
  private modeAfterTurn(mode: AgentMode): AgentMode {
    const { policy } = this.options;
    const model = this.pending.connection?.model ?? this.pending.model ?? this.currentModel;
    const profile = modelProfileFor(model, policy) ?? fallbackProfile(policy);
    const after = effectiveMode(mode, policy.modes, profile.maxMode);
    return isResearch(after) && !this.researchAvailable ? 'plan' : after;
  }

  /** Applies what was asked for during the turn, in the order it would have been. */
  private applyPending(): void {
    const { connection, model, mode } = this.pending;
    this.pending = {};
    if (!connection && model === undefined && mode === undefined) return;
    if (connection)
      this.setConnection(connection.provider, connection.model, connection.contextTokens);
    if (model !== undefined) this.setModel(model);
    const hadMessages = this.conversation.length > 0;
    const now = mode !== undefined ? this.setMode(mode) : undefined;
    this.options.events.emit({
      type: 'changes_applied',
      ...(connection || model !== undefined ? { model: this.currentModel } : {}),
      ...(now !== undefined ? { mode: now } : {}),
      ...(connection ? { server: connection.provider.label } : {}),
      conversationReset: hadMessages && this.conversation.length === 0,
    });
    this.logger.info('agent.changes_applied', {
      data: { model: connection !== undefined || model !== undefined, mode: now ?? null },
    });
  }

  /** Security profile of the current model. */
  get profile(): ModelProfile {
    const { policy } = this.options;
    return modelProfileFor(this.currentModel, policy) ?? fallbackProfile(policy);
  }

  /** Research mode's folder, if configured. */
  get researchDir(): string | undefined {
    return this.options.researchDir;
  }

  /** Research needs a search server and a research folder (ADR 0021 §8). */
  get researchAvailable(): boolean {
    return this.options.web != null && this.options.researchDir !== undefined;
  }

  /** Modes the user may pick under the admin policy and the model profile. */
  get modes(): AgentMode[] {
    return selectableModes(this.options.policy.modes, this.profile.maxMode).filter(
      (m) => !isResearch(m) || this.researchAvailable,
    );
  }

  /** Mode actually in effect (the requested mode, lowered if necessary). */
  get mode(): AgentMode {
    const mode = effectiveMode(this.requestedMode, this.options.policy.modes, this.profile.maxMode);
    return isResearch(mode) && !this.researchAvailable ? 'plan' : mode;
  }

  /**
   * Listeners told when a change of mode empties the conversation (the
   * session recorder starts a new session row, screens clear).
   */
  private readonly resetListeners: Array<() => void> = [];

  onConversationReset(listener: () => void): void {
    this.resetListeners.push(listener);
  }

  /**
   * Requests a mode and returns the mode that is actually in effect. A change
   * of mode forgets "for this session" approvals, so nothing granted under one
   * mode carries over to another. Moving into or out of research mode also
   * empties the conversation (ADR 0021 §8): what was read from the workspace
   * must not reach web search, and web content must not reach tools that
   * change the workspace.
   */
  setMode(mode: AgentMode): AgentMode {
    // During a turn: applied when it ends, so the turn keeps the mode it started in.
    if (this.turnActive) {
      this.pending.mode = mode;
      return this.modeAfterTurn(mode);
    }
    const before = this.mode;
    this.requestedMode = mode;
    const now = this.mode;
    if (now !== before) {
      this.approvals.reset();
      this.hostGrants.clear();
    }
    if (crossesResearch(before, now) && this.conversation.length > 0) {
      this.conversation.clear();
      this.contextManager = this.newContextManager();
      for (const listener of this.resetListeners) listener();
    }
    return now;
  }

  /**
   * Tool categories with at least one usable tool under the policy, the model
   * profile and the server, whatever the mode.
   */
  get toolCategories(): Set<ToolCategory> {
    const { tools, policy } = this.options;
    if (!this.provider.supportsTools) return new Set();
    const scope: ToolContextScope = { profile: this.profile, mode: 'auto' };
    return new Set(
      tools
        .list()
        .filter((tool) => this.usable(tool) && tools.check(tool, policy, scope).allowed)
        .map((tool) => tool.category),
    );
  }

  /** What `mode` does here, in one line ("읽기 자동 · 파일 쓰기 승인 · …"). */
  describeMode(mode: AgentMode): string {
    return describeMode(mode, this.options.policy.approval, this.toolCategories);
  }

  /** Project files as read before the latest turn (or `refreshProject`). */
  get projectFiles(): ProjectFiles {
    return this.project;
  }

  /**
   * Reads the project files again and puts them into the system prompt.
   * Research mode reads none: they are workspace content (ADR 0021 §8).
   */
  async refreshProject(): Promise<ProjectFiles> {
    const load = this.options.projectFiles;
    await this.refreshSkills();
    if (isResearch(this.mode)) {
      this.project = NO_PROJECT_FILES;
      this.conversation.setProject(skillsSection(this.skillList) ?? undefined);
      return this.project;
    }
    if (load) {
      try {
        this.project = await load();
      } catch {
        this.project = NO_PROJECT_FILES;
      }
    }
    const sections = [projectSection(this.project), skillsSection(this.skillList)].filter(
      (s): s is string => typeof s === 'string',
    );
    this.conversation.setProject(sections.length > 0 ? sections.join('\n\n') : undefined);
    if (!load) return this.project;
    this.logger.debug('agent.project_files', {
      data: {
        instructionsChars: this.project.instructions?.chars ?? 0,
        statusChars: this.project.status?.chars ?? 0,
        sessionRecords: this.project.sessionCount,
      },
    });
    return this.project;
  }

  /** Where commands run, or null when command execution is off or unavailable. */
  get exec(): ExecRunner | null {
    return this.execRunner;
  }

  /** Switches where commands run (`/sandbox`); the policy was checked by the caller. */
  setExec(runner: ExecRunner | null): void {
    this.execRunner = runner;
  }

  /** Web search state: unavailable (no search server in the policy), off or on. */
  get webSearch(): 'unavailable' | 'off' | 'on' {
    if (!this.options.web) return 'unavailable';
    return this.webActive ? 'on' : 'off';
  }

  /** Choosing research mode is the consent to search; elsewhere `/search on` is. */
  private get webActive(): boolean {
    return this.options.web != null && (this.webOn || isResearch(this.mode));
  }

  /**
   * The folder file tools work in: the workspace, or the research folder in
   * research mode. The research folder is created on first use and must stay
   * inside the workspace after links are resolved, and must not be sensitive.
   */
  private async toolRoot(): Promise<string> {
    const workspace = this.options.workspaceRoot;
    const dir = this.options.researchDir;
    if (!isResearch(this.mode) || dir === undefined) return workspace;
    const rel = relative(resolve(workspace), resolve(dir));
    if (rel === '' || rel.startsWith('..') || isAbsolute(rel) || this.files.match(rel)) {
      throw new BlackbearError(ErrorCode.PolicyFileDenied, '조사 폴더 설정이 올바르지 않습니다.');
    }
    await mkdir(dir, { recursive: true });
    const [realWorkspace, realDir] = await Promise.all([realpath(workspace), realpath(dir)]);
    const realRel = relative(realWorkspace, realDir);
    if (realRel === '' || realRel.startsWith('..') || isAbsolute(realRel)) {
      throw new BlackbearError(
        ErrorCode.PolicyFileDenied,
        '조사 폴더가 작업 폴더 밖을 가리킵니다(링크).',
      );
    }
    return dir;
  }

  /** Turns web search on or off for this session (`/search`); returns the state. */
  setWebSearch(on: boolean): 'unavailable' | 'off' | 'on' {
    this.webOn = on && this.options.web != null;
    return this.webSearch;
  }

  /** Why a tool cannot be used right now (runner or search missing), or null. */
  private unusable(tool: Tool): 'isolation_unavailable' | 'web_off' | 'ask_unavailable' | null {
    if (tool.capabilities.includes('shell.exec') && this.execRunner === null) {
      return 'isolation_unavailable';
    }
    if (tool.capabilities.includes('web.access') && !this.webActive) return 'web_off';
    if (tool.capabilities.includes('user.ask') && !this.options.questions) return 'ask_unavailable';
    return null;
  }

  /** Skills of the allowed folders; research mode keeps workspace content out (ADR 0021 §8). */
  private async refreshSkills(): Promise<void> {
    const load = this.options.skills;
    if (!load) return;
    try {
      const all = await load();
      this.skillList = isResearch(this.mode) ? all.filter((s) => s.source !== 'project') : all;
    } catch {
      this.skillList = [];
    }
  }

  /** Skills the model can read now (`use_skill`). */
  get skills(): readonly SkillInfo[] {
    return this.skillList;
  }

  /** Tools needing a runner or web search are not offered (or run) without them. */
  private usable(tool: Tool): boolean {
    return this.unusable(tool) === null;
  }

  /** Tool definitions offered to the model in the current mode. */
  private offeredSpecs(scope: ToolContextScope): ToolSpec[] {
    const { tools, policy } = this.options;
    return (
      tools
        .list()
        .filter((tool) => this.usable(tool) && tools.check(tool, policy, scope).allowed)
        // use_skill only while there are skills to read.
        .filter((tool) => !tool.capabilities.includes('skills.read') || this.skillList.length > 0)
        .map((tool) => tool.spec)
    );
  }

  /** File changes made in this session. */
  get changes(): ChangeJournal {
    return this.journal;
  }

  /**
   * Summarizes the older part of the conversation with the model and keeps the
   * latest requests as they are (`/compact`, ADR 0010). A failure or a cancel
   * leaves the conversation exactly as it was.
   */
  async compact(signal: AbortSignal, focus?: string): Promise<CompactResult> {
    const messages = [...this.conversation.messages];
    const before = this.contextUsage();
    const base = { before, messagesBefore: messages.length };
    const split = compactSplit(messages, COMPACT_KEEP_TURNS);
    if (split === null) return { ...base, status: 'nothing' };

    // The summary request must fit the window itself: about half of it for the transcript.
    const budget = Math.max(
      4_000,
      Math.floor(
        (this.contextTokens !== undefined ? this.contextTokens * 2 : this.options.maxContextChars) *
          0.5,
      ),
    );
    const transcript = compactTranscript(messages.slice(0, split), budget);
    const deadline = withDeadline(signal, this.options.turnTimeoutMs);
    let summary = '';
    try {
      for await (const chunk of this.provider.streamChat(
        {
          model: this.currentModel,
          messages: [
            { role: 'system', content: COMPACT_SYSTEM },
            { role: 'user', content: compactPrompt(transcript, focus) },
          ],
          tools: [],
          ...(this.options.maxTokens === undefined ? {} : { maxTokens: this.options.maxTokens }),
        },
        deadline.signal,
      )) {
        if (chunk.type === 'text') summary += chunk.delta;
      }
    } catch (err) {
      const cause = deadline.cause();
      if (cause === 'cancelled') return { ...base, status: 'cancelled' };
      return {
        ...base,
        status: 'failed',
        error:
          cause === 'timeout'
            ? new BlackbearError(ErrorCode.AgentTimeout, '요약 요청이 시간 제한을 넘었습니다.')
            : toBlackbearError(err),
      };
    } finally {
      deadline.dispose();
    }
    if (summary.trim() === '') {
      return {
        ...base,
        status: 'failed',
        error: new BlackbearError(
          ErrorCode.ProviderBadResponse,
          '모델이 요약을 돌려주지 않았습니다.',
        ),
      };
    }
    const first = messages.find((m) => m.role === 'user')?.content ?? '';
    const title = first.replace(SUMMARY_MARK, '').replace(/\s+/g, ' ').trim().slice(0, 40);
    this.conversation.replace(compactedHistory(title, summary, messages.slice(split)));
    const after = this.contextUsage();
    this.logger.info('agent.compacted', {
      data: {
        messagesBefore: messages.length,
        messagesAfter: this.conversation.length,
        usedBefore: before.used,
        usedAfter: after.used,
      },
    });
    return { ...base, status: 'compacted', after, messagesAfter: this.conversation.length };
  }

  /** Reverts the latest file change (`/undo`); throws BB_UNDO_REFUSED when it cannot. */
  async undoLastChange(): Promise<ChangeRecord> {
    const record = await this.journal.undoLast();
    recordAudit(this.logger, {
      type: 'file.undone',
      pathHash: auditPathHash(record.relative),
      deleted: record.created,
    });
    return record;
  }

  /** Reasoning effort sent with each request; undefined = server default. */
  get reasoningEffort(): ReasoningEffort | undefined {
    return this.effort;
  }

  setReasoningEffort(effort: ReasoningEffort | undefined): void {
    this.effort = effort;
  }

  /** Forgets "for this session" approvals, e.g. when a new conversation starts. */
  resetApprovals(): void {
    this.approvals.reset();
    this.hostGrants.clear();
  }

  /**
   * The question for a command reaching a host outside the allowlist (ADR
   * 0021 §3), or undefined when such hosts are refused: the policy says
   * "deny", the bridge is not used, or nobody can answer. "For this session"
   * covers that host and port only, never other hosts or web search.
   */
  private networkAsker(
    callId: string,
    opId: string,
  ): ((host: string, port: number, signal: AbortSignal) => Promise<boolean>) | undefined {
    const network = this.options.policy.execution.network;
    const isolation = this.execRunner?.isolation;
    if (
      network.mode !== 'allowlist' ||
      network.unlisted !== 'ask' ||
      (isolation !== 'wsl' && isolation !== 'linux' && isolation !== 'appcontainer') ||
      !this.approvalPort.interactive
    ) {
      return undefined;
    }
    return async (host, port, signal) => {
      const key = `${host}:${port}`;
      const audit = (approved: boolean, by: 'user' | 'session' | 'nobody'): void =>
        recordAudit(
          this.logger,
          {
            type: 'exec.network_asked',
            tool: 'run_command',
            callId,
            hostHash: createHash('sha256').update(host).digest('hex').slice(0, 12),
            port,
            approved,
            by,
          },
          opId,
        );
      if (this.hostGrants.has(key)) {
        audit(true, 'session');
        return true;
      }
      let answer: ApprovalAnswer;
      try {
        answer = await this.approvalPort.request(
          {
            tool: 'run_command',
            category: 'network',
            summary: key,
            grantLabel: `${key} 연결`,
            details: {
              title: `명령의 네트워크 연결: ${key}`,
              lines: [
                `실행 중인 명령이 관리자 허용 목록에 없는 주소에 연결하려 합니다: ${key}`,
                '허용하면 이 주소만 열립니다. 다른 주소는 따로 묻습니다.',
                '모르는 주소라면 거부하세요. 명령이 파일을 밖으로 보내려는 것일 수 있습니다.',
              ],
            },
          },
          signal,
        );
      } catch {
        answer = { approved: false };
      }
      if (answer.approved && answer.scope === 'session') this.hostGrants.add(key);
      audit(answer.approved, 'user');
      return answer.approved;
    };
  }

  /**
   * How full the model's context is with the conversation as it stands: the
   * request the next turn would send (system prompt with role, kept history,
   * tool definitions). Token counts are estimates corrected by the server's
   * reported usage; without a known context window the budget is characters.
   */
  contextUsage(): ContextUsage {
    const { maxContextChars } = this.options;
    const { provider, contextTokens } = this;
    const scope = this.scope();
    this.conversation.setRole(MODE_INSTRUCTIONS[scope.mode]);
    const specs = provider.supportsTools ? this.offeredSpecs(scope) : [];
    const build = this.context.build(this.conversation, estimateToolSpecTokens(specs));
    if (contextTokens === undefined) {
      const used = build.messages.reduce((sum, m) => sum + charSize(m), 0);
      return {
        unit: 'chars',
        used,
        limit: maxContextChars,
        droppedMessages: build.droppedMessages,
      };
    }
    return {
      unit: 'tokens',
      used: build.estimatedTokens,
      limit: contextTokens,
      droppedMessages: build.droppedMessages,
    };
  }

  /** Model calls allowed per request, or null when nobody set a limit (not counted). */
  get maxIterations(): number | null {
    return this.iterationLimit().value;
  }

  /**
   * The model-call limit and where it comes from (ADR 0020). There is none
   * unless the admin, the user, the model profile or the caller sets one.
   */
  iterationLimit(): {
    value: number | null;
    sources: { label: string; value: number }[];
    by: string;
  } {
    const { agent } = this.options.policy;
    const sources: { label: string; value: number }[] = [];
    if (agent.adminMaxIterations !== null) {
      sources.push({ label: '관리자 정책 agent.maxIterations', value: agent.adminMaxIterations });
    }
    if (agent.userMaxIterations !== undefined) {
      sources.push({ label: '사용자 설정 agent.maxIterations', value: agent.userMaxIterations });
    }
    const profileLimit = this.profile.maxIterations;
    if (
      profileLimit !== null &&
      (agent.maxIterations === null || profileLimit < agent.maxIterations)
    ) {
      sources.push({
        label: `모델 보안 프로필(${this.currentModel}) maxIterations`,
        value: profileLimit,
      });
    }
    if (this.options.maxIterations !== undefined) {
      sources.push({ label: '실행 옵션', value: this.options.maxIterations });
    }
    let value = lowerLimit(agent.maxIterations, profileLimit);
    for (const s of sources) value = lowerLimit(value, s.value);
    if (value !== null) value = Math.max(1, Math.min(HARD_MAX_ITERATIONS, value));
    const by =
      value === null ? '정한 곳 없음' : (sources.find((s) => s.value === value)?.label ?? '');
    return { value, sources, by };
  }

  /**
   * Asks the person whether to go on (iteration limit, a run of failures).
   * False when nobody can answer, the admin turned asking off, or the answer
   * is anything but the first option.
   */
  private async askToContinue(
    question: string,
    goOnLabel: string,
    opId: string,
    signal: AbortSignal,
  ): Promise<boolean> {
    const questions = this.questions;
    if (!questions || !this.options.policy.agent.askToContinue || signal.aborted) return false;
    const answer = await questions.ask({ question, options: [goOnLabel, '여기서 멈추기'] }, signal);
    if (signal.aborted) throw new BlackbearError(ErrorCode.AgentCancelled, '중단됨');
    const goOn = answer.kind === 'choice' && answer.index === 0;
    this.logger.info('agent.continue_asked', { opId, data: { continued: goOn } });
    return goOn;
  }

  /**
   * Takes changed limits (`/config`): the iteration limits (also inside the
   * model profiles) and the turn time limit. Nothing else of the policy changes
   * here; it was resolved from the same admin policy.
   */
  applyLimits(policy: Pick<EffectivePolicy, 'agent' | 'models'>, turnTimeoutMs?: number): void {
    this.options.policy = { ...this.options.policy, agent: policy.agent, models: policy.models };
    if (turnTimeoutMs !== undefined) this.options.turnTimeoutMs = turnTimeoutMs;
  }

  get turnTimeoutMs(): number {
    return this.options.turnTimeoutMs;
  }

  private scope(): ToolContextScope {
    return { profile: this.profile, mode: this.mode };
  }

  async runTurn(
    input: string,
    signal?: AbortSignal,
    images: readonly ImageAttachment[] = [],
  ): Promise<TurnResult> {
    this.turnActive = true;
    try {
      return await this.runTurnNow(input, signal, images);
    } finally {
      this.turnActive = false;
      this.applyPending();
    }
  }

  private async runTurnNow(
    input: string,
    signal: AbortSignal | undefined,
    images: readonly ImageAttachment[],
  ): Promise<TurnResult> {
    const { events } = this.options;
    // Files edited since the last turn (or by /save) are picked up here.
    await this.refreshProject();
    // Addresses the user wrote may be opened with web_fetch (ADR 0009).
    if (this.options.web) rememberUrls(this.options.web, input);
    const provider = this.provider;
    const opId = newOperationId('turn');
    const deadline = withDeadline(signal, this.options.turnTimeoutMs);
    this.deadline = deadline;
    const scope = this.scope();
    const model = this.currentModel;
    // null = no model-call limit: only repeats and failures stop a turn (ADR 0020).
    const step = this.maxIterations;
    let maxIterations = step;
    const toolSpecs: ToolSpec[] = provider.supportsTools ? this.offeredSpecs(scope) : [];
    const toolTokens = estimateToolSpecTokens(toolSpecs);
    const usage: Usage = { promptTokens: 0, completionTokens: 0 };
    this.turnUsage = usage;
    let trimmedReported = false;
    let iterations = 0;
    const stuck = new StuckDetector();
    let text = '';

    this.conversation.setRole(MODE_INSTRUCTIONS[scope.mode]);
    events.emit({ type: 'turn_start', opId });
    this.logger.info('agent.turn_start', {
      opId,
      data: {
        provider: provider.id,
        model,
        mode: scope.mode,
        toolCount: toolSpecs.length,
      },
    });
    this.conversation.append(
      images.length > 0
        ? { role: 'user', content: input, images }
        : { role: 'user', content: input },
    );

    const finish = (status: TurnStatus, error?: BlackbearError): TurnResult => {
      if (error) {
        // The hint (sanitized server text) is for the screen only; it is not logged.
        const base = error.hint ? `${error.message} - 서버 메시지: ${error.hint}` : error.message;
        // A server that refuses a request with images usually has a text-only model.
        const message =
          images.length > 0 && error.code === ErrorCode.ProviderBadRequest
            ? `${base}\n이미지를 받지 않는 모델일 수 있습니다. 이미지 표시를 지우고 다시 보내거나 이미지를 지원하는 모델(/model)로 바꾸세요.`
            : base;
        events.emit({ type: 'error', opId, code: error.code, message });
      }
      // Pasted images went with this turn only; keeping them would hold up to
      // megabytes each and resend them with every later request.
      if (images.length > 0) this.conversation.dropImages();
      events.emit({ type: 'turn_end', opId, status, iterations, usage });
      this.logger.log(status === 'completed' ? 'info' : 'warn', 'agent.turn_end', {
        opId,
        code: error?.code,
        data: { status, iterations, ...usage },
      });
      const result: TurnResult = { opId, status, iterations, text, usage };
      if (error)
        result.error = new BlackbearError(error.code, error.message, {
          cause: error,
          opId,
          details: error.details,
          ...(error.hint === undefined ? {} : { hint: error.hint }),
        });
      return result;
    };

    try {
      for (;;) {
        while (maxIterations === null || iterations < maxIterations) {
          iterations++;
          const checkpoint = this.conversation.length;
          events.emit({
            type: 'iteration_start',
            opId,
            iteration: iterations,
            maxIterations,
          });

          text = '';
          const calls: ToolCall[] = [];
          try {
            const ctx = this.context.build(this.conversation, toolTokens);
            if (ctx.droppedMessages > 0 && !trimmedReported) {
              trimmedReported = true;
              events.emit({
                type: 'context_trimmed',
                opId,
                droppedMessages: ctx.droppedMessages,
                estimatedTokens: ctx.estimatedTokens,
              });
            }
            const request = {
              model,
              messages: ctx.messages,
              tools: toolSpecs,
              ...(this.options.temperature === undefined
                ? {}
                : { temperature: this.options.temperature }),
              ...(this.options.maxTokens === undefined
                ? {}
                : { maxTokens: this.options.maxTokens }),
              ...(this.effort === undefined ? {} : { reasoningEffort: this.effort }),
            };
            for await (const chunk of provider.streamChat(request, deadline.signal)) {
              if (chunk.type === 'text') {
                text += chunk.delta;
                events.emit({ type: 'assistant_delta', opId, delta: chunk.delta });
              } else if (chunk.type === 'tool_call') {
                calls.push(chunk.call);
              } else if (chunk.usage) {
                usage.promptTokens += chunk.usage.promptTokens;
                usage.completionTokens += chunk.usage.completionTokens;
                this.context.observe(ctx, chunk.usage.promptTokens);
              }
            }
            this.conversation.append(
              calls.length > 0
                ? { role: 'assistant', content: text, toolCalls: calls }
                : { role: 'assistant', content: text },
            );
            events.emit({ type: 'assistant_message', opId, text, toolCallCount: calls.length });
            if (calls.length === 0) return finish('completed');

            let stop: { error: BlackbearError; problem: string } | null = null;
            for (const call of calls) {
              if (deadline.signal.aborted)
                throw new BlackbearError(ErrorCode.AgentCancelled, '중단됨');
              const content = await this.executeTool(call, opId, deadline.signal, scope);
              // Judged on what the call returned: the same call with a new result is progress.
              const verdict = stuck.record(call, content);
              this.conversation.append({
                role: 'tool',
                toolCallId: call.id,
                name: call.name,
                content: verdict.note ? `${content}\n\n${verdict.note}` : content,
              });
              if (verdict.stop && !stop)
                stop = { error: verdict.stop, problem: verdict.problem ?? '' };
            }
            // No progress: ask and wait. Only nobody to ask (or the admin
            // turning asking off) ends the turn here.
            if (stop) {
              this.logger.warn('agent.stuck', { opId, code: stop.error.code });
              const goOn = await this.askToContinue(
                `작업에 진전이 없어 보입니다: ${stop.problem} 계속할까요?`,
                '계속 진행',
                opId,
                deadline.signal,
              );
              if (!goOn) return finish('stuck', stop.error);
              stuck.reset();
            }
            // A run of failed or refused calls: ask before going on (or stop).
            if (stuck.failures >= FAILURE_LIMIT) {
              const goOn = await this.askToContinue(
                `도구 실행이 연속 ${stuck.failures}번 실패하거나 거부됐습니다. 작업을 계속할까요?`,
                '계속 진행',
                opId,
                deadline.signal,
              );
              if (!goOn) {
                return finish(
                  'stuck',
                  new BlackbearError(
                    ErrorCode.AgentConsecutiveFailures,
                    `도구 실행이 연속 ${stuck.failures}번 실패하거나 거부돼 멈췄습니다. 지금까지 한 작업은 대화에 남아 있습니다. 방법을 바꿔 다시 요청하세요.`,
                  ),
                );
              }
              stuck.resetFailures();
            }
          } catch (err) {
            // Keep the history well-formed: drop the half-finished iteration and
            // record what the user saw so far.
            this.conversation.truncate(checkpoint);
            this.conversation.append({
              role: 'assistant',
              content: text === '' ? CANCELLED_MARKER : text,
            });
            throw err;
          }
        }
        // A set limit is how far a turn goes without asking (ADR 0020): an
        // interactive session may go on, block by block.
        if (maxIterations === null || step === null) break;
        const goOn = await this.askToContinue(
          `모델 호출 한도(${maxIterations}회)에 도달했습니다. 작업을 계속할까요?`,
          `${step}회 더 진행`,
          opId,
          deadline.signal,
        );
        if (!goOn) break;
        maxIterations += step;
      }
      return finish(
        'max_iterations',
        new BlackbearError(
          ErrorCode.AgentMaxIterations,
          maxIterationsMessage(iterations, this.iterationLimit()),
        ),
      );
    } catch (err) {
      const cause = deadline.cause();
      if (cause === 'cancelled') {
        return finish(
          'cancelled',
          new BlackbearError(ErrorCode.AgentCancelled, '사용자가 요청을 취소했습니다.'),
        );
      }
      if (cause === 'timeout') {
        return finish(
          'timeout',
          new BlackbearError(
            ErrorCode.AgentTimeout,
            `턴 시간 제한(${this.options.turnTimeoutMs}ms)을 초과했습니다.`,
          ),
        );
      }
      return finish('error', toBlackbearError(err));
    } finally {
      if (this.deadline === deadline) this.deadline = undefined;
      if (this.turnUsage === usage) this.turnUsage = undefined;
      deadline.dispose();
    }
  }

  /**
   * Runs delegate_tasks' sub-agents (ADR 0024). Each is a new agent on the
   * same server with a fresh conversation, read and web tools only, no
   * questions, its own change journal and the admin's iteration limit. In
   * research mode it runs in research mode too, so workspace content never
   * meets web search.
   */
  private delegator(): DelegatePort {
    const settings = this.options.policy.agent.subagents;
    const model = settings.model ?? this.currentModel;
    return createDelegator({
      maxParallel: settings.maxParallel,
      maxTasks: settings.maxTasks,
      model,
      events: this.options.events,
      approvals: this.approvalPort,
      logger: this.logger,
      addUsage: (u) => {
        if (!this.turnUsage) return;
        this.turnUsage.promptTokens += u.promptTokens;
        this.turnUsage.completionTokens += u.completionTokens;
      },
      runOne: async (task, io, signal) => this.runSubagent(task, model, io, signal),
    });
  }

  /**
   * Why a writing sub-agent (ADR 0026) cannot run here, or null when it can:
   * the turn's mode must change files, the policy must allow writing, and
   * there must be a place for work copies.
   */
  private whyNoWriting(): string | null {
    if (!this.options.workcopyDir) return '이 실행에서는 작업 복사본을 만들 수 없음';
    if (isResearch(this.mode) || this.mode === 'plan')
      return `${this.mode} 모드라 파일을 고칠 수 없음`;
    if (this.options.policy.approval.write === 'deny') return '관리자 정책이 파일 쓰기를 막음';
    const tools = this.profile.tools;
    if (!tools.includes('edit_file') && !tools.includes('create_file')) {
      return '파일 쓰기 도구가 허용되지 않음';
    }
    return null;
  }

  /** Change sets of writing sub-agents, for apply_changes (ADR 0026). */
  private changeSetPort(): ChangeSetPort {
    return {
      plan: async (id) => {
        const set = this.changeSets.get(id);
        if (!set) {
          throw new BlackbearError(
            ErrorCode.ToolFailed,
            `변경 묶음이 없습니다: ${id} (이미 적용했거나 다른 대화의 것)`,
          );
        }
        return planApply(set.copy, set.changes, 'apply_changes');
      },
      done: async (id, written) => {
        const set = this.changeSets.get(id);
        for (const c of written) {
          recordAudit(this.logger, {
            type: 'file.written',
            tool: 'apply_changes',
            callId: id,
            pathHash: auditPathHash(c.relative),
            added: c.preview.added,
            removed: c.preview.removed,
            by: 'user',
          });
        }
        if (set) await removeWorkcopy(set.copy).catch(() => undefined);
        this.changeSets.delete(id);
      },
    };
  }

  private async runSubagent(
    task: DelegateTask,
    model: string,
    io: { events: EventDispatcher; approvals: ApprovalPort },
    signal: AbortSignal,
  ): Promise<SubagentOutcome> {
    const blocked = task.write ? this.whyNoWriting() : null;
    const writing = task.write === true && blocked === null;
    // Read and web tools; a writing task also edits and creates files, in its copy only.
    const tools = new ToolRegistry(
      this.options.tools
        .list()
        .filter(
          (t) =>
            ((t.category === 'read' || t.category === 'network') &&
              !t.capabilities.includes('user.ask') &&
              !t.capabilities.includes('agent.delegate')) ||
            (writing && (t.spec.name === 'edit_file' || t.spec.name === 'create_file')),
        ),
    );
    const research = isResearch(this.mode);
    const web = this.webActive ? this.options.web : null;
    let copy: Workcopy | undefined;
    if (writing && this.options.workcopyDir) {
      const name = `${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`;
      copy = await createWorkcopy(
        this.options.workspaceRoot,
        join(this.options.workcopyDir, name),
        this.files,
        signal,
      );
    }
    // Writes into the copy go ahead: the workspace is only changed by
    // apply_changes, which asks like any other write. Other questions
    // (reads, when the rules ask for them) still go to the person.
    const approvals: ApprovalPort = copy
      ? {
          interactive: io.approvals.interactive,
          request: (request, s) =>
            request.category === 'write'
              ? Promise.resolve({ approved: true, scope: 'once' })
              : io.approvals.request(request, s),
        }
      : io.approvals;
    // Everything the agent was given, minus the person's questions (a sub-agent
    // stops instead of asking); approvals, commands and web are set below.
    const base: AgentOptions = { ...this.options };
    delete base.questions;
    const child = new Agent(
      new Conversation(
        withCompanyPrompt(
          copy ? SUBAGENT_WRITE_SYSTEM : SUBAGENT_SYSTEM,
          this.options.policy.agent.systemPrompt,
        ),
      ),
      {
        ...base,
        provider: this.provider,
        model,
        // manual, so no mode above the admin's limit; the wrapper above answers
        // the copy's write questions.
        mode: copy ? 'manual' : research ? 'research' : 'plan',
        tools,
        changes: new ChangeJournal(),
        exec: null,
        web,
        webSearch: web !== null,
        approvals,
        events: io.events,
        maxIterations: this.options.policy.agent.subagents.maxIterations,
        contextTokens: this.contextTokens,
        reasoningEffort: this.effort,
        subagent: true,
        ...(copy ? { workspaceRoot: copy.root } : {}),
      },
    );
    await child.refreshProject();
    const result = await child.runTurn(`# 작업: ${task.title}\n\n${task.instructions}`, signal);
    const outcome: SubagentOutcome = {
      opId: result.opId,
      status: result.status,
      text: result.text,
      iterations: result.iterations,
      ...(result.usage ? { usage: result.usage } : {}),
      ...(result.error ? { errorMessage: result.error.message } : {}),
      ...(blocked ? { note: `쓰기 작업으로 맡겼지만 읽기만 했습니다: ${blocked}` } : {}),
    };
    if (copy) {
      const changes = await workcopyChanges(copy, this.files, new AbortController().signal).catch(
        () => [],
      );
      if (changes.length === 0) {
        await removeWorkcopy(copy).catch(() => undefined);
      } else {
        const id = `cs${++this.changeSetSeq}`;
        this.changeSets.set(id, { copy, changes });
        outcome.changeSet = id;
        outcome.changes = changes.map((c) => ({
          path: c.path,
          kind: c.kind,
          added: c.added,
          removed: c.removed,
        }));
      }
    }
    return outcome;
  }

  /**
   * Runs a wait on a person (approval, question) with the turn's clock
   * stopped: the time limit is for the model's work, not for reading and
   * deciding. Cancelling (Esc, Ctrl+C) still ends the wait at once.
   */
  private async waitForPerson<T>(wait: () => Promise<T>): Promise<T> {
    const deadline = this.deadline;
    deadline?.pause();
    try {
      return await wait();
    } finally {
      deadline?.resume();
    }
  }

  /**
   * Runs one tool call: permission check, approval, execution, secret
   * masking. Failures and refusals become tool results for the model, not
   * turn errors.
   */
  private async executeTool(
    call: ToolCall,
    opId: string,
    signal: AbortSignal,
    scope: ToolContextScope,
  ): Promise<string> {
    const { events, tools, policy } = this.options;
    const tool = tools.get(call.name);

    let args: unknown;
    let argsValid = true;
    try {
      args = JSON.parse(call.arguments === '' ? '{}' : call.arguments);
    } catch {
      argsValid = false;
    }
    const summary = tool && argsValid ? displaySummary(tool.summarize?.(args)) : '';
    events.emit({ type: 'tool_call', opId, callId: call.id, toolName: call.name, summary });

    const deny = (reason: ToolDeniedReason, message: string): string => {
      events.emit({ type: 'tool_denied', opId, callId: call.id, toolName: call.name, reason });
      return message;
    };

    if (!tool) {
      recordAudit(
        this.logger,
        { type: 'tool.denied', tool: 'unknown', callId: call.id, reason: 'unknown_tool' },
        opId,
      );
      return deny('unknown_tool', `오류 [${ErrorCode.ToolNotFound}]: 존재하지 않는 도구입니다.`);
    }
    const checked = tools.check(tool, policy, scope);
    const missing = checked.allowed ? this.unusable(tool) : null;
    const decision:
      | { allowed: true }
      | { allowed: false; reason: ToolDenyReason | 'web_off' | 'ask_unavailable' } =
      missing !== null ? { allowed: false, reason: missing } : checked;
    if (!decision.allowed) {
      recordAudit(
        this.logger,
        { type: 'tool.denied', tool: call.name, callId: call.id, reason: decision.reason },
        opId,
      );
      return deny(
        decision.reason,
        decision.reason === 'web_off'
          ? `오류 [${ErrorCode.PolicyToolDenied}]: 웹 검색이 꺼져 있습니다. 필요하면 사용자에게 /search on 을 안내하세요.`
          : decision.reason === 'ask_unavailable'
            ? `오류 [${ErrorCode.PolicyToolDenied}]: 이 실행에서는 사용자에게 물을 수 없습니다. 질문은 응답 본문에 쓰세요.`
            : `오류 [${ErrorCode.PolicyToolDenied}]: 정책에 의해 이 도구 실행이 거부되었습니다. 같은 호출을 다시 하지 말고, 다른 방법을 찾거나 사용자에게 알리세요.`,
      );
    }

    const result = (ok: boolean, resultSummary: string, detail: string, masked = 0): void => {
      events.emit({
        type: 'tool_result',
        opId,
        callId: call.id,
        toolName: call.name,
        ok,
        summary: resultSummary,
        detail,
        masked,
      });
    };

    if (!argsValid) {
      result(false, ErrorCode.ToolArgsInvalid, '');
      return `오류 [${ErrorCode.ToolArgsInvalid}]: 인자가 올바른 JSON이 아닙니다.`;
    }

    let root: string;
    try {
      root = await this.toolRoot();
    } catch (err) {
      const error = toBlackbearError(err, ErrorCode.ToolFailed);
      result(false, error.code, error.message);
      return `오류 [${error.code}]: ${error.message}`;
    }
    const ctx: ToolContext = {
      signal,
      workspaceRoot: root,
      files: this.files,
      opId,
      changes: this.journal,
      ...(this.execRunner ? { exec: this.execRunner } : {}),
      ...(this.webActive && this.options.web ? { web: this.options.web } : {}),
      ...(this.questions ? { questions: this.questions } : {}),
      skills: { list: () => this.skillList },
      callId: call.id,
      ...(this.options.subagent
        ? {}
        : { delegate: this.delegator(), changeSets: this.changeSetPort() }),
    };
    const askNetwork = this.networkAsker(call.id, opId);
    if (askNetwork) ctx.askNetwork = askNetwork;
    const failed = (err: unknown): string => {
      if (signal.aborted) throw err;
      const error = toBlackbearError(err, ErrorCode.ToolFailed);
      if (error.code === ErrorCode.PolicyFileDenied) {
        const pattern = error.details['pattern'];
        recordAudit(
          this.logger,
          {
            type: 'file.sensitive_blocked',
            tool: call.name,
            callId: call.id,
            pattern: typeof pattern === 'string' ? pattern : '',
          },
          opId,
        );
      } else {
        this.logger.warn('agent.tool_failed', {
          opId,
          code: error.code,
          data: { tool: call.name },
        });
      }
      result(false, error.code, error.message);
      return `오류 [${error.code}]: ${error.message}`;
    };

    // Tools with a visible effect are prepared first, so the approval shows the actual change.
    let prepared: PreparedCall | undefined;
    if (tool.prepare) {
      try {
        prepared = await tool.prepare(args, ctx);
      } catch (err) {
        return failed(err);
      }
    }
    const change = prepared?.preview;
    const pathHash = change ? auditPathHash(change.path) : '';
    if (change) {
      recordAudit(
        this.logger,
        {
          type: 'file.write_requested',
          tool: call.name,
          callId: call.id,
          pathHash,
          created: change.created,
          added: change.added,
          removed: change.removed,
        },
        opId,
      );
    }

    // Plan and research write documents only; code, configuration and the like wait for another mode.
    if (
      (scope.mode === 'plan' || isResearch(scope.mode)) &&
      tool.category === 'write' &&
      !(change && isDocumentPath(change.path))
    ) {
      recordAudit(
        this.logger,
        { type: 'tool.denied', tool: call.name, callId: call.id, reason: 'mode_not_permitted' },
        opId,
      );
      return deny(
        'mode_not_permitted',
        isResearch(scope.mode)
          ? `오류 [${ErrorCode.PolicyToolDenied}]: 자료 조사 모드에서는 조사 폴더에 문서(.md, .txt 등)만 쓸 수 있습니다.`
          : `오류 [${ErrorCode.PolicyToolDenied}]: Plan 모드에서는 문서(.md, .txt 등)만 쓸 수 있습니다. 코드 변경은 계획에 적고, 사용자가 다른 모드로 바꾼 뒤 진행하세요.`,
      );
    }

    // Approval: the admin rule is the ceiling, the mode decides whether "allow" asks.
    // Project files (BLACKBEAR.md, .blackbear/*.md) go without a question in every
    // mode unless the edit replaces the whole file (ADR 0008).
    // In research mode paths are relative to the research folder, so there are no project files.
    const mode = scope.mode;
    const automatic =
      !isResearch(mode) &&
      tool.category === 'write' &&
      change !== undefined &&
      isProjectFilePath(change.path) &&
      prepared?.replacesAll !== true;
    const asks =
      !(automatic && this.approvals.rule(tool.category) === 'allow') &&
      this.approvals.decide(tool.category, mode) === 'ask';
    if (asks) {
      recordAudit(
        this.logger,
        { type: 'approval.requested', tool: call.name, callId: call.id, category: tool.category },
        opId,
      );
    }
    const outcome = await this.approvals.authorize(
      {
        tool: call.name,
        category: tool.category,
        summary,
        ...(prepared?.grantKey === undefined ? {} : { grantKey: prepared.grantKey }),
        ...(prepared?.grantLabel === undefined ? {} : { grantLabel: prepared.grantLabel }),
        ...(change ? { preview: change } : {}),
        ...(prepared?.details ? { details: prepared.details } : {}),
      },
      signal,
      mode,
      automatic,
    );
    if (signal.aborted) throw new BlackbearError(ErrorCode.AgentCancelled, '중단됨');
    if (asks || !outcome.allowed) {
      recordAudit(
        this.logger,
        {
          type: 'approval.resolved',
          tool: call.name,
          callId: call.id,
          approved: outcome.allowed,
          by: outcome.by,
          ...(outcome.allowed && outcome.scope ? { scope: outcome.scope } : {}),
        },
        opId,
      );
    }
    if (!outcome.allowed) {
      if (change) {
        recordAudit(
          this.logger,
          {
            type: 'file.write_rejected',
            tool: call.name,
            callId: call.id,
            pathHash,
            reason: 'approval',
          },
          opId,
        );
      }
      return deny(
        `approval_${outcome.by}`,
        `오류 [${ErrorCode.ApprovalDenied}]: ${APPROVAL_DENY_TEXT[outcome.by]}. 이 도구를 다시 요청하지 말고 사용자에게 설명하세요.`,
      );
    }
    recordAudit(this.logger, { type: 'tool.allowed', tool: call.name, callId: call.id }, opId);

    let output: string;
    try {
      output = prepared ? await prepared.run() : await tool.execute(args, ctx);
    } catch (err) {
      if (change && !signal.aborted) {
        const code = toBlackbearError(err).code;
        recordAudit(
          this.logger,
          {
            type: 'file.write_rejected',
            tool: call.name,
            callId: call.id,
            pathHash,
            reason: code === ErrorCode.FileConflict ? 'conflict' : 'failed',
          },
          opId,
        );
      }
      return failed(err);
    }
    if (change) {
      recordAudit(
        this.logger,
        {
          type: 'file.written',
          tool: call.name,
          callId: call.id,
          pathHash,
          added: change.added,
          removed: change.removed,
          by: outcome.by,
        },
        opId,
      );
      // Work records stay out of Git: the folder ignores itself.
      if (!isResearch(mode) && inProjectDir(change.path)) {
        await ensureProjectDirIgnored(this.options.workspaceRoot).catch(() => undefined);
      }
      events.emit({
        type: 'file_changed',
        opId,
        callId: call.id,
        toolName: call.name,
        preview: change,
        by: outcome.by,
      });
    }
    const ran = prepared?.outcome;
    if (ran?.commandHash !== undefined && this.execRunner) {
      recordAudit(
        this.logger,
        {
          type: 'exec.finished',
          tool: call.name,
          callId: call.id,
          isolation: this.execRunner.isolation,
          exitCode: ran.exitCode ?? null,
          durationMs: ran.durationMs ?? 0,
          outputBytes: ran.outputBytes ?? 0,
          commandHash: ran.commandHash,
        },
        opId,
      );
    }
    const web = prepared?.outcome;
    if (web?.queryHash !== undefined) {
      recordAudit(
        this.logger,
        {
          type: 'web.searched',
          tool: call.name,
          callId: call.id,
          queryHash: web.queryHash,
          results: web.resultCount ?? 0,
        },
        opId,
      );
    }
    if (web?.webHost !== undefined) {
      recordAudit(
        this.logger,
        {
          type: 'web.fetched',
          tool: call.name,
          callId: call.id,
          host: web.webHost,
          status: web.httpStatus ?? 0,
          bytes: web.outputBytes ?? 0,
        },
        opId,
      );
    }
    const committed = prepared?.outcome;
    if (committed?.commit !== undefined) {
      recordAudit(
        this.logger,
        {
          type: 'git.committed',
          tool: call.name,
          callId: call.id,
          fileCount: committed.fileCount ?? 0,
          commit: committed.commit,
        },
        opId,
      );
    }
    // Tool results go to the model; secret-looking values are replaced first.
    const masked = maskSecrets(output);
    if (masked.count > 0) {
      recordAudit(
        this.logger,
        { type: 'tool.secret_masked', tool: call.name, callId: call.id, count: masked.count },
        opId,
      );
    }
    const shown = tool.summarizeResult
      ? displaySummary(tool.summarizeResult(masked.text))
      : `${masked.text.length}자`;
    result(true, shown, preview(masked.text), masked.count);
    return masked.text;
  }
}

/**
 * The same call (tool and arguments) returning the same result this many
 * times in one turn stops it; one time fewer, the model is warned.
 */
export const REPEAT_LIMIT = 4;
/** Two calls alternating (A, B, A, B, …) this many rounds stop the turn. */
export const ALTERNATE_ROUNDS = 3;
/** Failed or refused calls in a row before asking whether to go on. */
export const FAILURE_LIMIT = 5;

/** Tool results that report a failure or a refusal (see executeTool). */
const FAILED_RESULT = /^오류 \[/;

/**
 * Notices a turn that makes no progress (ADR 0020): the same action giving
 * the same result again and again, two actions in a ping-pong, or a run of
 * failures. Different calls, or the same call with a new result, are progress
 * and are never counted against the model.
 */
class StuckDetector {
  private readonly seen = new Map<string, number>();
  private readonly history: { key: string; tool: string }[] = [];
  private failed = 0;

  get failures(): number {
    return this.failed;
  }

  resetFailures(): void {
    this.failed = 0;
  }

  /** After the person chose to go on: counting starts over. */
  reset(): void {
    this.seen.clear();
    this.history.length = 0;
    this.failed = 0;
  }

  /**
   * `stop` (with `problem`, what happened, for the question) means no
   * progress: the agent asks the person whether to go on.
   */
  record(
    call: ToolCall,
    result: string,
  ): { note?: string; stop?: BlackbearError; problem?: string } {
    const digest = createHash('sha256').update(result).digest('hex').slice(0, 16);
    const key = `${callKey(call)}\u0000${digest}`;
    const count = (this.seen.get(key) ?? 0) + 1;
    this.seen.set(key, count);
    this.history.push({ key, tool: call.name });
    this.failed = FAILED_RESULT.test(result) ? this.failed + 1 : 0;
    if (count >= REPEAT_LIMIT) {
      return {
        problem: `${call.name}을(를) 같은 인자로 불러 같은 결과를 ${count}번 받았습니다.`,
        stop: new BlackbearError(
          ErrorCode.AgentRepeatedCalls,
          `같은 동작을 되풀이해 멈췄습니다: ${call.name}을(를) 같은 인자로 불러 같은 결과를 ${count}번 받았습니다. 지금까지 한 작업은 대화에 남아 있습니다. 방법을 바꿔 다시 요청하세요.`,
        ),
      };
    }
    const h = this.history;
    const n = h.length;
    if (n >= ALTERNATE_ROUNDS * 2) {
      const last = h.slice(n - ALTERNATE_ROUNDS * 2);
      const a = last[last.length - 1];
      const b = last[last.length - 2];
      const alternating =
        a !== undefined &&
        b !== undefined &&
        a.key !== b.key &&
        last.every((e, i) => e.key === ((last.length - 1 - i) % 2 === 0 ? a.key : b.key));
      if (alternating) {
        return {
          problem: `${b.tool}와(과) ${a.tool}을(를) 같은 결과로 번갈아 ${ALTERNATE_ROUNDS}번 불렀습니다.`,
          stop: new BlackbearError(
            ErrorCode.AgentRepeatedCalls,
            `같은 동작을 되풀이해 멈췄습니다: ${b.tool}와(과) ${a.tool}을(를) 같은 결과로 번갈아 ${ALTERNATE_ROUNDS}번 불렀습니다. 지금까지 한 작업은 대화에 남아 있습니다. 방법을 바꿔 다시 요청하세요.`,
          ),
        };
      }
    }
    if (count === REPEAT_LIMIT - 1) {
      return {
        note: `[흑곰] 이 호출(${call.name})은 같은 인자로 같은 결과를 ${count}번 냈습니다. 같은 호출을 다시 하지 말고 앞의 결과를 쓰거나 다른 방법으로 진행하세요. 한 번 더 같으면 사용자에게 계속할지 묻습니다.`,
      };
    }
    return {};
  }
}

/** Tool name plus arguments with sorted keys, so key order does not hide a repeat. */
function callKey(call: ToolCall): string {
  const sorted = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(sorted);
    if (value && typeof value === 'object') {
      return Object.fromEntries(
        Object.entries(value as Record<string, unknown>)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([k, v]) => [k, sorted(v)]),
      );
    }
    return value;
  };
  try {
    return `${call.name} ${JSON.stringify(sorted(JSON.parse(call.arguments || '{}')))}`;
  } catch {
    return `${call.name} ${call.arguments}`;
  }
}

/**
 * Says which setting set the limit (the smallest one) and that the work can
 * go on: the conversation keeps every tool result, so "계속" picks it up.
 */
export function maxIterationsMessage(
  value: number,
  limit: { sources: { label: string; value: number }[]; by: string },
): string {
  const parts = limit.sources.map(
    (s) => `${s.label} ${s.value}${s.label === limit.by ? ' (적용)' : ''}`,
  );
  return [
    `모델 호출 한도에 도달해 멈췄습니다(이번 요청에서 모델 호출 ${value}회).`,
    `한도: ${parts.join(' · ')}.`,
    '지금까지 한 작업은 대화에 남아 있습니다. "계속"이라고 보내면 이어서 진행합니다. 한도를 바꾸려면 위 설정을 고치세요(사용자 설정은 관리자 한도보다 낮게만 정할 수 있음).',
  ].join('\n');
}

const SUMMARY_MAX = 80;
const PREVIEW_LINES = 40;

/** One line, length-capped: summaries come from model arguments. */
function displaySummary(value: string | undefined): string {
  const line = (value ?? '').replace(/\s+/g, ' ').trim();
  return line.length > SUMMARY_MAX ? `${line.slice(0, SUMMARY_MAX)}…` : line;
}

function preview(text: string): string {
  const lines = text.split('\n');
  if (lines.length <= PREVIEW_LINES) return text;
  return `${lines.slice(0, PREVIEW_LINES).join('\n')}\n…(${lines.length - PREVIEW_LINES}줄 더)`;
}
