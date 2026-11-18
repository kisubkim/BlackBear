// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { labeledApprovals } from '@blackbear/core';
import type { TurnStatus } from '@blackbear/core';
import type { AgentMode, ApprovalPort } from '@blackbear/policy';
import type { Usage } from '@blackbear/providers';
import type { Telemetry } from '@blackbear/telemetry';
import { BlackbearError, ErrorCode } from '@blackbear/shared';
import type { ProviderSetup, Runtime } from './runtime.js';
import { createSession } from './session.js';
import type { Session, SessionOptions } from './session.js';

/**
 * Background tasks (ADR 0025): whole requests that run in conversations of
 * their own while the person keeps working in the one on screen. Each task is
 * an ordinary session (same policy, mode rules, approvals and saving), so it
 * can later be opened with /resume. At most `maxParallel` run at a time; the
 * rest wait in line. Tasks cannot ask the person questions (ask_user) and
 * stop at their limits; their approval questions wait in the shared queue.
 */

export type TaskStatus = 'queued' | 'running' | TurnStatus;

export interface TaskInfo {
  id: number;
  title: string;
  mode: AgentMode;
  status: TaskStatus;
  /** Model calls so far. */
  iteration: number;
  /** The last tool it called (display only). */
  step: string;
  /** Files it changed. */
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
}

export type TaskChange = 'added' | 'started' | 'progress' | 'ended';
type Listener = (task: TaskInfo, change: TaskChange) => void;

/** Waiting plus running tasks kept at most (finished ones stay listed). */
export const MAX_OPEN_TASKS = 20;
const TITLE_CHARS = 40;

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
}

const isOpen = (t: TaskInfo): boolean => t.status === 'queued' || t.status === 'running';

export class TaskQueue {
  private readonly tasks: Task[] = [];
  private readonly listeners = new Set<Listener>();
  private seq = 0;
  private running = 0;

  constructor(private readonly options: TaskQueueOptions) {}

  /** How many may run at once (admin `agent.tasks.maxParallel`, lowered by the user); 0 = off. */
  get maxParallel(): number {
    return this.options.runtime.policy.agent.tasks.maxParallel;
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

  /** Puts a request in line; it starts when a place is free. */
  add(prompt: string, mode: AgentMode): TaskInfo {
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
      iteration: 0,
      step: '',
      files: 0,
      createdAt: new Date(),
      controller: new AbortController(),
    };
    this.tasks.push(task);
    this.options.runtime.logger.info('task.added', { data: { id: task.id, mode } });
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

  private info(t: Task): TaskInfo {
    const { prompt: _prompt, controller: _controller, ...rest } = t;
    void _prompt;
    void _controller;
    return { ...rest };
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
    runtime.logger.info('task.started', { data: { id: t.id } });
    let session: Session | undefined;
    try {
      const create = this.options.createSession ?? createSession;
      session = await create(runtime, this.options.setup(), {
        approvals: labeledApprovals(this.options.approvals, `작업 #${t.id}: ${t.title}`),
        ...(this.options.telemetry ? { telemetry: this.options.telemetry } : {}),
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
      t.status = result.status;
      t.answer = result.text;
      if (result.error) t.error = result.error.message;
      if (result.usage) t.usage = result.usage;
      const id = session.recorder?.currentId;
      if (id) t.sessionId = id;
    } catch (err) {
      t.status = t.controller.signal.aborted ? 'cancelled' : 'error';
      t.error = err instanceof Error ? err.message : String(err);
    } finally {
      session?.close();
      t.endedAt = new Date();
      runtime.logger.info('task.ended', {
        data: { id: t.id, status: t.status, iterations: t.iteration, files: t.files },
      });
      this.notify(t, 'ended');
    }
  }
}
