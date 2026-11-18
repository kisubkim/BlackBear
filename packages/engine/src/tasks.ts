// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { labeledApprovals } from '@blackbear/core';
import type { TurnStatus } from '@blackbear/core';
import { SensitivePathMatcher, auditPathHash, recordAudit } from '@blackbear/policy';
import type { AgentMode, ApprovalPort } from '@blackbear/policy';
import type { Usage } from '@blackbear/providers';
import type { Telemetry } from '@blackbear/telemetry';
import { BlackbearError, ErrorCode, toBlackbearError } from '@blackbear/shared';
import { createWorkcopy, planApply, removeWorkcopy, workcopyChanges } from '@blackbear/tools';
import type { ApplyPlan, ChangeJournal, Workcopy, WorkcopyChange } from '@blackbear/tools';
import type { ProviderSetup, Runtime } from './runtime.js';
import { createSession, purgeBackups, workcopyRoot } from './session.js';
import type { Session, SessionOptions } from './session.js';

/**
 * Background tasks (ADR 0025): whole requests that run in conversations of
 * their own while the person keeps working in the one on screen. Each task is
 * an ordinary session (same policy, mode rules, approvals and saving), so it
 * can later be opened with /resume. At most `maxParallel` run at a time; the
 * rest wait in line. Tasks cannot ask the person questions (ask_user) and
 * stop at their limits; their approval questions wait in the shared queue.
 *
 * Work copies (ADR 0026): a task in a mode that changes files runs in a copy
 * of the workspace by default, so tasks running side by side never write over
 * each other or the person's work. Its changes reach the workspace only with
 * `apply`: one approval with every file's diff, a conflict check per file and
 * the change journal (backup, /undo).
 */

export type TaskStatus = 'queued' | 'running' | TurnStatus;

export interface TaskInfo {
  id: number;
  title: string;
  mode: AgentMode;
  status: TaskStatus;
  /** Works in a copy of the workspace (ADR 0026). */
  isolated: boolean;
  /** Model calls so far. */
  iteration: number;
  /** The last tool it called (display only). */
  step: string;
  /** Files it changed (in the copy when isolated). */
  files: number;
  createdAt: Date;
  startedAt?: Date;
  endedAt?: Date;
  /** Saved session, for /resume. */
  sessionId?: string;
  /** Its final answer (display only; never logged). */
  answer?: string;
  error?: string;
  usage?: Usage;
  /** What the copy changed, once the task ended (isolated tasks only). */
  changes?: WorkcopyChange[];
  /** The copy's changes went into the workspace, or were thrown away. */
  outcome?: 'applied' | 'discarded';
  /** Where the copy is, while it is kept. */
  copyRoot?: string;
}

export type TaskChange = 'added' | 'started' | 'progress' | 'ended';
type Listener = (task: TaskInfo, change: TaskChange) => void;

/** Waiting plus running tasks kept at most (finished ones stay listed). */
export const MAX_OPEN_TASKS = 20;
/** Work copies left behind (changes never applied) are removed after this many days. */
export const WORKCOPY_RETENTION_DAYS = 14;
const TITLE_CHARS = 40;
const WRITING_MODES: readonly AgentMode[] = ['manual', 'auto-edit', 'auto'];

export interface TaskQueueOptions {
  runtime: Runtime;
  /** The server and model in use when a task starts (they may change with /server, /model). */
  setup: () => ProviderSetup;
  /** The shared approval queue of the screen. */
  approvals: ApprovalPort;
  telemetry?: Telemetry;
  /** Whether web search is on in the conversation on screen. */
  webSearch?: () => boolean;
  /** For tests. */
  createSession?: (
    runtime: Runtime,
    setup: ProviderSetup,
    options: SessionOptions,
  ) => Promise<Session>;
}

interface Task extends TaskInfo {
  prompt: string;
  controller: AbortController;
  copy?: Workcopy;
}

const isOpen = (t: TaskInfo): boolean => t.status === 'queued' || t.status === 'running';

export class TaskQueue {
  private readonly tasks: Task[] = [];
  private readonly listeners = new Set<Listener>();
  private seq = 0;
  private running = 0;

  constructor(private readonly options: TaskQueueOptions) {
    purgeBackups(workcopyRoot(options.runtime), WORKCOPY_RETENTION_DAYS);
  }

  /** How many may run at once (admin `agent.tasks.maxParallel`, lowered by the user); 0 = off. */
  get maxParallel(): number {
    return this.options.runtime.policy.agent.tasks.maxParallel;
  }

  private get files(): SensitivePathMatcher {
    return new SensitivePathMatcher(this.options.runtime.policy.files.deny);
  }

  onChange(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  list(): TaskInfo[] {
    return this.tasks.map((t) => this.info(t));
  }

  get(id: number): TaskInfo | undefined {
    const t = this.tasks.find((x) => x.id === id);
    return t ? this.info(t) : undefined;
  }

  /**
   * Puts a request in line; it starts when a place is free. Tasks in a mode
   * that changes files work in a copy unless `isolated` is false.
   */
  add(prompt: string, mode: AgentMode, options: { isolated?: boolean } = {}): TaskInfo {
    const text = prompt.trim();
    if (this.maxParallel === 0) {
      throw new BlackbearError(
        ErrorCode.PolicyToolDenied,
        '관리자 정책이 백그라운드 작업을 허용하지 않습니다(agent.tasks.maxParallel).',
      );
    }
    if (text === '') throw new BlackbearError(ErrorCode.CliUsage, '작업 내용을 적으세요.');
    if (this.tasks.filter(isOpen).length >= MAX_OPEN_TASKS) {
      throw new BlackbearError(
        ErrorCode.CliUsage,
        `기다리거나 진행 중인 작업이 ${MAX_OPEN_TASKS}개입니다. 끝난 뒤에 더하세요.`,
      );
    }
    const flat = text.replace(/\s+/g, ' ');
    const task: Task = {
      id: ++this.seq,
      title: flat.length > TITLE_CHARS ? `${flat.slice(0, TITLE_CHARS)}…` : flat,
      prompt: text,
      mode,
      status: 'queued',
      isolated: options.isolated ?? WRITING_MODES.includes(mode),
      iteration: 0,
      step: '',
      files: 0,
      createdAt: new Date(),
      controller: new AbortController(),
    };
    this.tasks.push(task);
    this.options.runtime.logger.info('task.added', {
      data: { id: task.id, mode, isolated: task.isolated },
    });
    this.notify(task, 'added');
    this.pump();
    return this.info(task);
  }

  /** Stops a running task or takes a waiting one out of line. */
  cancel(id: number): boolean {
    const t = this.tasks.find((x) => x.id === id);
    if (!t || !isOpen(t)) return false;
    if (t.status === 'queued') {
      t.status = 'cancelled';
      t.endedAt = new Date();
      this.notify(t, 'ended');
    } else {
      t.controller.abort();
    }
    return true;
  }

  /** At the end of the program: everything stops. */
  cancelAll(): void {
    for (const t of this.tasks) if (isOpen(t)) this.cancel(t.id);
  }

  /** Resolves when nothing is running (tests, shutdown). */
  async idle(): Promise<void> {
    while (this.tasks.some(isOpen)) await new Promise((r) => setTimeout(r, 10));
  }

  /** Copies whose changes were neither applied nor discarded (kept on disk for a while). */
  leftovers(): TaskInfo[] {
    return this.tasks.filter((t) => t.copy && !t.outcome).map((t) => this.info(t));
  }

  /** What applying an ended task's copy would write, file by file. */
  async plan(id: number): Promise<ApplyPlan> {
    const t = this.ended(id);
    const copy = t.copy;
    if (!copy || !t.changes)
      throw new BlackbearError(ErrorCode.CliUsage, `작업 #${id}에는 합칠 변경이 없습니다.`);
    return planApply(copy, t.changes, 'task_apply');
  }

  /**
   * Writes an ended task's changes into the workspace: one approval with
   * every file's diff, then each file through the journal (conflict check
   * right before writing, backup, /undo). Files changed in the workspace
   * since the copy was made are never overwritten.
   */
  async apply(
    id: number,
    io: { journal: ChangeJournal; approvals: ApprovalPort; signal: AbortSignal },
  ): Promise<string[]> {
    const { runtime } = this.options;
    const t = this.ended(id);
    // The copy may hold files written by commands; they reach the workspace
    // only where the person could have written files at all.
    const writeTools = ['edit_file', 'create_file'].some((n) =>
      runtime.policy.tools.allowed.includes(n),
    );
    if (runtime.policy.approval.write === 'deny' || !writeTools) {
      throw new BlackbearError(
        ErrorCode.PolicyToolDenied,
        '관리자 정책이 파일 쓰기를 허용하지 않아 작업의 변경을 합칠 수 없습니다.',
      );
    }
    const plan = await this.plan(id);
    const out: string[] = [];
    if (plan.changes.length === 0) {
      out.push(`작업 #${id}: 합칠 변경이 없습니다.`);
    } else {
      const lines: string[] = [];
      for (const c of plan.changes) {
        lines.push(
          `${c.created ? '새 파일' : '수정'} ${c.relative} (+${c.preview.added} -${c.preview.removed})`,
        );
      }
      if (plan.conflicts.length > 0)
        lines.push('', `충돌(작업 폴더에서 그사이 바뀜, 적용 안 함): ${plan.conflicts.join(', ')}`);
      if (plan.skipped.length > 0)
        lines.push(...plan.skipped.map((s) => `적용 안 함: ${s.path} - ${s.reason}`));
      for (const c of plan.changes) lines.push('', `── ${c.relative}`, ...c.preview.lines);
      const single = plan.changes.length === 1 ? plan.changes[0] : undefined;
      const answer = await io.approvals.request(
        {
          tool: 'task_apply',
          category: 'write',
          summary: `작업 #${id}의 변경 ${plan.changes.length}개 파일`,
          grantLabel: '작업 변경 합치기',
          ...(single ? { preview: single.preview } : {}),
          details: { title: `작업 #${id}의 변경을 작업 폴더에 합치기: ${t.title}`, lines },
        },
        io.signal,
      );
      if (!answer.approved)
        return [`작업 #${id}: 합치지 않았습니다(승인 안 함). 복사본은 남아 있습니다.`];
      let written = 0;
      for (const change of plan.changes) {
        try {
          await io.journal.apply(change);
          written++;
          recordAudit(runtime.logger, {
            type: 'file.written',
            tool: 'task_apply',
            callId: `task-${id}`,
            pathHash: auditPathHash(change.relative),
            added: change.preview.added,
            removed: change.preview.removed,
            by: 'user',
          });
        } catch (err) {
          const e = toBlackbearError(err);
          out.push(
            `  ${change.relative}: ${e.code === ErrorCode.FileConflict ? '그사이 바뀌어 쓰지 않음' : e.message}`,
          );
        }
      }
      out.unshift(
        `작업 #${id}: 파일 ${written}개를 작업 폴더에 합쳤습니다(/undo 로 하나씩 되돌리기).`,
      );
      for (const c of plan.conflicts) out.push(`  ${c}: 작업 폴더에서 그사이 바뀌어 적용하지 않음`);
      for (const s of plan.skipped) out.push(`  ${s.path}: ${s.reason}`);
    }
    await this.forget(t, 'applied');
    runtime.logger.info('task.applied', {
      data: { id, files: plan.changes.length, conflicts: plan.conflicts.length },
    });
    return out;
  }

  /** Throws away an ended task's copy and its changes. */
  async discard(id: number): Promise<void> {
    const t = this.ended(id);
    if (!t.copy) throw new BlackbearError(ErrorCode.CliUsage, `작업 #${id}에는 복사본이 없습니다.`);
    await this.forget(t, 'discarded');
  }

  private ended(id: number): Task {
    const t = this.tasks.find((x) => x.id === id);
    if (!t) throw new BlackbearError(ErrorCode.CliUsage, `작업이 없습니다: ${id}`);
    if (isOpen(t))
      throw new BlackbearError(ErrorCode.CliUsage, `작업 #${id}은 아직 끝나지 않았습니다.`);
    if (t.outcome) {
      throw new BlackbearError(
        ErrorCode.CliUsage,
        `작업 #${id}의 변경은 이미 ${t.outcome === 'applied' ? '합쳤습니다' : '버렸습니다'}.`,
      );
    }
    return t;
  }

  private async forget(t: Task, outcome: 'applied' | 'discarded'): Promise<void> {
    if (t.copy) await removeWorkcopy(t.copy).catch(() => undefined);
    t.outcome = outcome;
    delete t.copy;
    this.notify(t, 'progress');
  }

  private info(t: Task): TaskInfo {
    const { prompt: _prompt, controller: _controller, copy, ...rest } = t;
    void _prompt;
    void _controller;
    return { ...rest, ...(copy ? { copyRoot: copy.root } : {}) };
  }

  private notify(t: Task, change: TaskChange): void {
    const info = this.info(t);
    for (const l of this.listeners) {
      try {
        l(info, change);
      } catch {
        // A broken screen must not stop the tasks.
      }
    }
  }

  private pump(): void {
    while (this.running < this.maxParallel) {
      const next = this.tasks.find((t) => t.status === 'queued');
      if (!next) return;
      this.running++;
      void this.run(next).finally(() => {
        this.running--;
        this.pump();
      });
    }
  }

  private async run(t: Task): Promise<void> {
    const { runtime } = this.options;
    t.status = 'running';
    t.startedAt = new Date();
    this.notify(t, 'started');
    runtime.logger.info('task.started', { data: { id: t.id, isolated: t.isolated } });
    let session: Session | undefined;
    let final: TaskStatus = 'error';
    try {
      if (t.isolated) {
        const name = `${Date.now().toString(36)}-${randomBytes(3).toString('hex')}-${t.id}`;
        t.copy = await createWorkcopy(
          runtime.io.cwd,
          join(workcopyRoot(runtime), name),
          this.files,
          t.controller.signal,
        );
      }
      const create = this.options.createSession ?? createSession;
      session = await create(runtime, this.options.setup(), {
        approvals: labeledApprovals(this.options.approvals, `작업 #${t.id}: ${t.title}`),
        ...(this.options.telemetry ? { telemetry: this.options.telemetry } : {}),
        ...(t.copy ? { workspaceRoot: t.copy.root } : {}),
      });
      const { agent, events } = session;
      agent.setMode(t.mode);
      if (this.options.webSearch?.()) agent.setWebSearch(true);
      events.on('iteration_start', (e) => {
        t.iteration = e.iteration;
        this.notify(t, 'progress');
      });
      events.on('tool_call', (e) => {
        t.step = e.summary ? `${e.toolName} ${e.summary}` : e.toolName;
        this.notify(t, 'progress');
      });
      events.on('file_changed', () => {
        t.files++;
      });
      const result = await agent.runTurn(t.prompt, t.controller.signal);
      final = result.status;
      t.answer = result.text;
      if (result.error) t.error = result.error.message;
      if (result.usage) t.usage = result.usage;
      const id = session.recorder?.currentId;
      if (id) t.sessionId = id;
    } catch (err) {
      final = t.controller.signal.aborted ? 'cancelled' : 'error';
      t.error = err instanceof Error ? err.message : String(err);
    } finally {
      session?.close();
      // What the copy changed, even when the task stopped part way.
      if (t.copy) {
        try {
          t.changes = await workcopyChanges(t.copy, this.files, new AbortController().signal);
        } catch {
          t.changes = [];
        }
        if (t.changes.length === 0) {
          await removeWorkcopy(t.copy).catch(() => undefined);
          delete t.copy;
        }
      }
      // Only now the task counts as ended: its changes are known.
      t.status = final;
      t.endedAt = new Date();
      runtime.logger.info('task.ended', {
        data: {
          id: t.id,
          status: t.status,
          iterations: t.iteration,
          files: t.files,
          changes: t.changes?.length ?? 0,
        },
      });
      this.notify(t, 'ended');
    }
  }
}
