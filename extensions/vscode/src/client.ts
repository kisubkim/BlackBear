// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import type { ChildProcess, SpawnOptions } from 'node:child_process';
import { createInterface } from 'node:readline';
import type {
  AddServerResult,
  AgentEvent,
  ApprovalAnswer,
  ApprovalRequest,
  ConfigResult,
  InitializeResult,
  McpPromptsResult,
  McpResult,
  ModelsResult,
  PolicyResult,
  PromptResult,
  QuestionAnswer,
  ResumeResult,
  ServerState,
  ServersResult,
  SessionList,
  SetConfigResult,
  SetModeResult,
  SkillPreview,
  SkillsResult,
  UsageResult,
  UserQuestion,
} from './protocol.js';
import { SUPPORTED_PROTOCOL_VERSIONS } from './protocol.js';
import { RpcConnection, RpcRequestError } from './rpc.js';

export type Spawn = (command: string, args: string[], options: SpawnOptions) => ChildProcess;

export interface ClientHandlers {
  onEvent: (event: AgentEvent) => void;
  /** A question to show; answer it with `answerApproval`. */
  onApproval: (id: string, request: ApprovalRequest) => void;
  /** The question is no longer open (answered, or the turn was cancelled). */
  onApprovalClosed: (id: string) => void;
  /** A model question (ask_user); answer it with `answerQuestion`. */
  onQuestion?: (id: string, question: UserQuestion) => void;
  onQuestionClosed?: (id: string) => void;
  /** Diagnostics from the process's stderr (never shown in the chat). */
  onStderr: (text: string) => void;
  /** The process ended; `expected` is false when it was not asked to stop. */
  onExit: (code: number | null, expected: boolean) => void;
}

export interface ClientOptions {
  command: string;
  args: string[];
  cwd: string;
  env?: NodeJS.ProcessEnv;
  spawn: Spawn;
  handlers: ClientHandlers;
  /** How long `stop` waits before killing the process. */
  stopTimeoutMs?: number;
}

/** Shown when the installed Blackbear speaks another protocol version. */
export const PROTOCOL_MISMATCH = (version: unknown): string =>
  `설치된 흑곰의 연동 프로토콜(${String(version)})을 이 확장이 지원하지 않습니다. 흑곰과 확장을 같은 버전으로 맞추세요.`;

/**
 * One `blackbear serve --stdio` process. Approval questions stay open until
 * the person answers; anything else (closing, stopping) answers "no".
 */
export class BlackbearClient {
  private child: ChildProcess | undefined;
  private rpc: RpcConnection | undefined;
  private stopping = false;
  private exited: Promise<void> | undefined;
  private readonly approvals = new Map<string, (answer: ApprovalAnswer) => void>();
  private readonly questions = new Map<string, (answer: QuestionAnswer) => void>();

  constructor(private readonly options: ClientOptions) {}

  get running(): boolean {
    return this.child !== undefined;
  }

  async start(): Promise<InitializeResult> {
    if (this.child) throw new Error('이미 실행 중입니다.');
    const { handlers } = this.options;
    const child = this.options.spawn(this.options.command, this.options.args, {
      cwd: this.options.cwd,
      env: this.options.env ?? process.env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      shell: false,
    });
    this.child = child;
    this.stopping = false;
    const rpc = new RpcConnection(
      (line) => {
        if (child.stdin && !child.stdin.writableEnded) child.stdin.write(line);
      },
      (method, params) => this.notification(method, params),
      (method, params, id) => this.request(method, params, String(id)),
    );
    this.rpc = rpc;
    if (child.stdout) createInterface({ input: child.stdout }).on('line', (l) => rpc.receive(l));
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (text: string) => handlers.onStderr(text));
    child.stdin?.on('error', () => undefined); // reported through 'exit'
    const exited = new Promise<void>((resolve) => {
      let done = false;
      const finish = (code: number | null): void => {
        if (done) return;
        done = true;
        rpc.close();
        this.refuseApprovals();
        this.dismissQuestions();
        if (this.child === child) {
          this.child = undefined;
          this.rpc = undefined;
        }
        handlers.onExit(code, this.stopping);
        resolve();
      };
      child.on('exit', (code) => finish(code));
      child.on('error', (err) => {
        handlers.onStderr(`${err.message}\n`);
        finish(null);
      });
    });
    this.exited = exited;
    let result: InitializeResult;
    try {
      // Questions are offered to the model only when we say we can show them.
      result = (await rpc.request('initialize', {
        capabilities: { questions: this.options.handlers.onQuestion !== undefined },
      })) as InitializeResult;
    } catch (err) {
      // Policy or configuration problem: nothing can run, so the process goes away.
      await this.stop();
      throw err;
    }
    if (!SUPPORTED_PROTOCOL_VERSIONS.includes(result.protocolVersion)) {
      await this.stop();
      throw new RpcRequestError(0, PROTOCOL_MISMATCH(result.protocolVersion));
    }
    return result;
  }

  prompt(text: string): Promise<PromptResult> {
    return this.call('prompt', { text }) as Promise<PromptResult>;
  }

  cancel(): void {
    this.rpc?.notify('cancel');
  }

  setMode(mode: string): Promise<SetModeResult> {
    return this.call('setMode', { mode }) as Promise<SetModeResult>;
  }

  status(): Promise<ServerState> {
    return this.call('status') as Promise<ServerState>;
  }

  newSession(): Promise<ServerState> {
    return this.call('newSession') as Promise<ServerState>;
  }

  sessions(all = false): Promise<SessionList> {
    return this.call('sessions', { all }) as Promise<SessionList>;
  }

  resume(id: string): Promise<ResumeResult> {
    return this.call('resume', { id }) as Promise<ResumeResult>;
  }

  // ---- Servers and models (ADR 0042) ----

  servers(): Promise<ServersResult> {
    return this.call('servers') as Promise<ServersResult>;
  }

  models(): Promise<ModelsResult> {
    return this.call('models') as Promise<ModelsResult>;
  }

  addServer(params: { url: string; name?: string; apiKeyEnv?: string }): Promise<AddServerResult> {
    return this.call('addServer', params) as Promise<AddServerResult>;
  }

  useServer(name: string): Promise<ServersResult> {
    return this.call('useServer', { name }) as Promise<ServersResult>;
  }

  removeServer(name: string): Promise<ServersResult> {
    return this.call('removeServer', { name }) as Promise<ServersResult>;
  }

  setModel(model: string, connection?: string): Promise<ServersResult> {
    return this.call('setModel', {
      model,
      ...(connection ? { connection } : {}),
    }) as Promise<ServersResult>;
  }

  config(): Promise<ConfigResult> {
    return this.call('config') as Promise<ConfigResult>;
  }

  setConfig(key: string, value: string): Promise<SetConfigResult> {
    return this.call('setConfig', { key, value }) as Promise<SetConfigResult>;
  }

  policy(): Promise<PolicyResult> {
    return this.call('policy') as Promise<PolicyResult>;
  }

  // ---- Skills, MCP servers and usage (ADR 0042 stage 3) ----

  skills(): Promise<SkillsResult> {
    return this.call('skills') as Promise<SkillsResult>;
  }

  skillPreview(url: string): Promise<SkillPreview> {
    return this.call('skillPreview', { url }) as Promise<SkillPreview>;
  }

  skillAdd(url: string): Promise<SkillsResult> {
    return this.call('skillAdd', { url }) as Promise<SkillsResult>;
  }

  skillUpdate(name?: string): Promise<SkillsResult> {
    return this.call('skillUpdate', name ? { name } : {}) as Promise<SkillsResult>;
  }

  skillRemove(name: string): Promise<SkillsResult> {
    return this.call('skillRemove', { name }) as Promise<SkillsResult>;
  }

  mcp(): Promise<McpResult> {
    return this.call('mcp') as Promise<McpResult>;
  }

  mcpReconnect(name?: string): Promise<McpResult> {
    return this.call('mcpReconnect', name ? { name } : {}) as Promise<McpResult>;
  }

  mcpPrompts(server: string): Promise<McpPromptsResult> {
    return this.call('mcpPrompts', { server }) as Promise<McpPromptsResult>;
  }

  mcpPrompt(
    server: string,
    prompt: string,
    args: Record<string, string>,
  ): Promise<{ text: string }> {
    return this.call('mcpPrompt', { server, prompt, args }) as Promise<{ text: string }>;
  }

  usage(): Promise<UsageResult> {
    return this.call('usage') as Promise<UsageResult>;
  }

  answerQuestion(id: string, answer: QuestionAnswer): void {
    const resolve = this.questions.get(id);
    if (!resolve) return;
    this.questions.delete(id);
    resolve(answer);
    this.options.handlers.onQuestionClosed?.(id);
  }

  answerApproval(id: string, answer: ApprovalAnswer): void {
    const resolve = this.approvals.get(id);
    if (!resolve) return;
    this.approvals.delete(id);
    resolve(answer);
    this.options.handlers.onApprovalClosed(id);
  }

  /** Asks the process to shut down, then kills it if it does not end in time. */
  async stop(): Promise<void> {
    const child = this.child;
    if (!child) return;
    this.stopping = true;
    this.refuseApprovals();
    this.dismissQuestions();
    // Let the refusals reach the process before its input closes.
    await new Promise((resolve) => setImmediate(resolve));
    const exited = this.exited ?? Promise.resolve();
    this.rpc?.request('shutdown').catch(() => undefined);
    child.stdin?.end();
    const timeout = this.options.stopTimeoutMs ?? 3000;
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      exited,
      new Promise<void>((resolve) => {
        timer = setTimeout(() => {
          child.kill();
          resolve();
        }, timeout);
      }),
    ]);
    clearTimeout(timer);
  }

  private call(method: string, params?: object): Promise<unknown> {
    if (!this.rpc) return Promise.reject(new RpcRequestError(-1, '흑곰이 실행 중이 아닙니다.'));
    return this.rpc.request(method, params);
  }

  private notification(method: string, params: unknown): void {
    if (method === 'event' && params && typeof params === 'object') {
      this.options.handlers.onEvent(params as AgentEvent);
    } else if (method === 'approvalCancelled') {
      const id = (params as { id?: unknown } | undefined)?.id;
      if (typeof id === 'string') this.answerApproval(id, { approved: false });
    } else if (method === 'questionCancelled') {
      const id = (params as { id?: unknown } | undefined)?.id;
      if (typeof id === 'string') this.answerQuestion(id, { kind: 'dismissed' });
    }
  }

  private request(method: string, params: unknown, id: string): Promise<unknown> {
    if (method === 'question') return this.question(params, id);
    if (method !== 'approval') return Promise.reject(new Error(`unknown method ${method}`));
    const request = (params as { request?: ApprovalRequest } | undefined)?.request;
    // A question without content cannot be shown, so it is refused.
    if (!request || typeof request !== 'object') return Promise.resolve({ approved: false });
    return new Promise((resolve) => {
      this.approvals.set(id, resolve);
      this.options.handlers.onApproval(id, request);
    });
  }

  private question(params: unknown, id: string): Promise<unknown> {
    const p = (params ?? {}) as { question?: unknown; options?: unknown };
    const onQuestion = this.options.handlers.onQuestion;
    const valid =
      typeof p.question === 'string' &&
      Array.isArray(p.options) &&
      p.options.every((o) => typeof o === 'string');
    if (!onQuestion || !valid) return Promise.resolve({ kind: 'dismissed' });
    return new Promise((resolve) => {
      this.questions.set(id, resolve);
      onQuestion(id, { question: p.question as string, options: p.options as string[] });
    });
  }

  private dismissQuestions(): void {
    for (const id of [...this.questions.keys()]) this.answerQuestion(id, { kind: 'dismissed' });
  }

  private refuseApprovals(): void {
    for (const id of [...this.approvals.keys()]) this.answerApproval(id, { approved: false });
  }
}
