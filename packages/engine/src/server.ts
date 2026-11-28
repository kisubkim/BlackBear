// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { AGENT_MODES } from '@blackbear/policy';
import type { AgentMode, ApprovalAnswer, ApprovalPort, ApprovalRequest } from '@blackbear/policy';
import { BlackbearError, ErrorCode, toBlackbearError } from '@blackbear/shared';
import type { ChatMessage } from '@blackbear/providers';
import type { UserAnswer, UserQuestion, UserQuestionPort } from '@blackbear/tools';
import type { Telemetry } from '@blackbear/telemetry';
import { createProvider, createTelemetry } from './runtime.js';
import type { ProviderSetup, Runtime, RuntimeDeps } from './runtime.js';
import { createSession } from './session.js';
import {
  installSkills,
  installedSkills,
  previewSkills,
  removeSkill,
  updateSkills,
} from './skills-sync.js';
import type { Session, SessionOptions } from './session.js';

/**
 * Editor protocol (ADR 0017): JSON-RPC 2.0, one message per line, over the
 * process's stdin/stdout. The client (a VS Code extension) starts
 * `blackbear serve --stdio`; the engine, the admin policy and the isolation
 * are the installed Blackbear's, exactly as in the terminal.
 */
export const PROTOCOL_VERSION = 1;

/**
 * Additions within protocol version 1 that a client can look for in the
 * `initialize` result (`features`): model questions (when the client says it
 * can show them), the saved-conversation list, and research mode (a mode
 * whose change may empty the conversation: `setMode` then says
 * `conversationReset: true`), and sub-agents (`subagent_start`, `_step`,
 * `_end` events of delegate_tasks, ADR 0024; older clients ignore them).
 * `panels` (skills, MCP servers, ADR 0042 stage 3) is the engine's own.
 * `settings` (servers, models, my settings, usage, ADR 0042) is added when the
 * CLI gives a settings port.
 */
export const PROTOCOL_FEATURES = [
  'questions',
  'sessions',
  'research',
  'subagents',
  'panels',
] as const;

/** Longest typed answer accepted for a model question. */
const ANSWER_MAX_CHARS = 2000;

/** JSON-RPC error codes: the standard ones and the protocol's own (-32000 range). */
export const RpcError = {
  ParseError: -32700,
  InvalidRequest: -32600,
  MethodNotFound: -32601,
  InvalidParams: -32602,
  /** A Blackbear error (`data.code` holds the BB_ code). */
  Blackbear: -32000,
  NotInitialized: -32001,
  Busy: -32002,
} as const;

type Id = string | number;
interface Message {
  jsonrpc?: unknown;
  id?: unknown;
  method?: unknown;
  params?: unknown;
  result?: unknown;
  error?: unknown;
}

export interface ServeOptions {
  runtime: Runtime;
  deps?: RuntimeDeps;
  sessionOptions?: SessionOptions;
  /** Incoming lines (stdin); the server ends when they end. */
  input: AsyncIterable<string>;
  /** Writes one outgoing line (without the newline). */
  write: (line: string) => void;
  /** Test hook: replaces the configured provider (a scripted mock). */
  provider?: ProviderSetup;
  /** Server and model settings for this session (ADR 0042); the CLI gives it. */
  settings?: (session: Session) => SettingsPort;
}

/** A saved LLM server connection as the editor sees it. */
export interface ServerEntry {
  name: string;
  server: string;
  baseUrl: string;
  model?: string | undefined;
  toolCalling?: boolean | undefined;
  current: boolean;
  /** Why the policy does not allow this address now, if it does not. */
  denied?: string | undefined;
}

/** A model an editor can pick: from a saved connection, or the current unsaved server. */
export interface ModelEntry {
  id: string;
  allowed: boolean;
  connection?: string | undefined;
  current?: boolean | undefined;
}

/** A user setting as /config shows it (ADR 0042 stage 2). */
export interface ConfigEntry {
  key: string;
  label: string;
  /** The user's own value. */
  mine: string;
  /** What the admin policy allows or sets. */
  admin: string;
  /** The value in effect now. */
  effective: string;
  /** When a change takes effect. */
  applies: string;
  /** Accepted values, for the help line. */
  values: string;
  /** The user's own value as typed ("" when unset), and the choices when there are few. */
  input?: { value: string; choices?: readonly { value: string; label: string }[] } | undefined;
}

/** The user's settings next to the admin policy, as /config shows them. */
export interface ConfigView {
  settings: readonly ConfigEntry[];
  /** Admin-only items: shown, never changed here. */
  adminRows: readonly { label: string; value: string }[];
  paths: { user: string; admin: string };
}

/**
 * Servers and models (ADR 0042): the same code as the terminal's /server and
 * /model, so adding a server never widens the policy (personal mode excepted,
 * where the person's own policy takes it) and every change is saved as the
 * default for the next start.
 */
export interface SettingsPort {
  servers(): ServerEntry[];
  addServer(
    params: {
      url: string;
      name?: string;
      model?: string;
      apiKeyEnv?: string;
      contextTokens?: number;
    },
    signal: AbortSignal,
  ): Promise<{ name: string; notes: string[] }>;
  useServer(name: string, signal: AbortSignal): Promise<void>;
  removeServer(name: string): void;
  models(): Promise<ModelEntry[]>;
  setModel(id: string, connection?: string): Promise<{ ok: true } | { ok: false; reason: string }>;
  /** /config: the user's settings, checked against the admin policy (stage 2). */
  config(): ConfigView;
  /** Saves one setting ("default" removes it); throws with the reason when refused. */
  setConfig(key: string, value: string): string;
  /** The whole effective policy, as `blackbear policy show` prints it. */
  policyText(): string;
  /** /status rows: model, server, context, tools, policy, session, update (stage 3). */
  statusRows(): readonly { label: string; value: string }[];
}

const isId = (v: unknown): v is Id => typeof v === 'string' || typeof v === 'number';
const record = (v: unknown): Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

/**
 * Approval questions go to the client as requests. Anything but a clear
 * "approved" answer is a refusal, and a cancelled turn refuses what is open.
 */
class ClientApprovals implements ApprovalPort {
  readonly interactive = true;
  private next = 1;
  private readonly open = new Map<string, (answer: ApprovalAnswer) => void>();

  constructor(private readonly send: (message: object) => void) {}

  request(request: ApprovalRequest, signal: AbortSignal): Promise<ApprovalAnswer> {
    if (signal.aborted) return Promise.resolve({ approved: false });
    const id = `bb-${this.next++}`;
    return new Promise((resolve) => {
      const done = (answer: ApprovalAnswer): void => {
        if (!this.open.delete(id)) return;
        signal.removeEventListener('abort', onAbort);
        resolve(answer);
      };
      const onAbort = (): void => {
        done({ approved: false });
        this.send({ jsonrpc: '2.0', method: 'approvalCancelled', params: { id } });
      };
      this.open.set(id, done);
      signal.addEventListener('abort', onAbort, { once: true });
      this.send({ jsonrpc: '2.0', id, method: 'approval', params: { request } });
    });
  }

  /** A client response; false when it answers nothing we asked. */
  answer(id: Id, result: unknown): boolean {
    const done = this.open.get(String(id));
    if (!done) return false;
    const r = record(result);
    done(
      r['approved'] === true
        ? { approved: true, scope: r['scope'] === 'session' ? 'session' : 'once' }
        : { approved: false },
    );
    return true;
  }

  refuseAll(): void {
    for (const done of [...this.open.values()]) done({ approved: false });
  }
}

/**
 * ask_user questions go to the client as requests (only when the client said
 * in `initialize` that it can show them). A choice must name one of the
 * options; anything else, an error answer or a cancelled turn is "no answer".
 */
class ClientQuestions implements UserQuestionPort {
  private next = 1;
  private readonly open = new Map<
    string,
    { question: UserQuestion; done: (a: UserAnswer) => void }
  >();

  constructor(private readonly send: (message: object) => void) {}

  ask(question: UserQuestion, signal: AbortSignal): Promise<UserAnswer> {
    if (signal.aborted) return Promise.resolve({ kind: 'dismissed' });
    const id = `bbq-${this.next++}`;
    return new Promise((resolve) => {
      const done = (answer: UserAnswer): void => {
        if (!this.open.delete(id)) return;
        signal.removeEventListener('abort', onAbort);
        resolve(answer);
      };
      const onAbort = (): void => {
        done({ kind: 'dismissed' });
        this.send({ jsonrpc: '2.0', method: 'questionCancelled', params: { id } });
      };
      this.open.set(id, { question, done });
      signal.addEventListener('abort', onAbort, { once: true });
      this.send({
        jsonrpc: '2.0',
        id,
        method: 'question',
        params: { question: question.question, options: question.options },
      });
    });
  }

  static owns(id: Id): boolean {
    return String(id).startsWith('bbq-');
  }

  answer(id: Id, result: unknown): void {
    const entry = this.open.get(String(id));
    if (!entry) return;
    const r = record(result);
    const index = r['index'];
    const text = r['text'];
    if (r['kind'] === 'choice' && typeof index === 'number' && Number.isInteger(index)) {
      const option = entry.question.options[index];
      entry.done(
        option === undefined ? { kind: 'dismissed' } : { kind: 'choice', index, text: option },
      );
    } else if (r['kind'] === 'text' && typeof text === 'string' && text.trim() !== '') {
      entry.done({ kind: 'text', text: text.trim().slice(0, ANSWER_MAX_CHARS) });
    } else {
      entry.done({ kind: 'dismissed' });
    }
  }

  refuseAll(): void {
    for (const entry of [...this.open.values()]) entry.done({ kind: 'dismissed' });
  }
}

/** User and assistant text of a saved conversation, for the editor to show. */
function displayMessages(
  messages: readonly ChatMessage[],
): { role: 'user' | 'assistant'; text: string }[] {
  const shown: { role: 'user' | 'assistant'; text: string }[] = [];
  for (const m of messages) {
    if ((m.role === 'user' || m.role === 'assistant') && m.content.trim() !== '') {
      shown.push({ role: m.role, text: m.content });
    }
  }
  return shown;
}

/** Runs the editor protocol until the input ends or the client asks to shut down. */
export async function serve(options: ServeOptions): Promise<number> {
  const { runtime, input, write } = options;
  const deps = options.deps ?? {};
  const { logger } = runtime;
  const send = (message: object): void => write(JSON.stringify(message));
  const approvals = new ClientApprovals(send);
  const questions = new ClientQuestions(send);
  let session: Session | undefined;
  let telemetry: Telemetry | undefined;
  let settings: SettingsPort | undefined;
  let turn: AbortController | undefined;
  let stopping = false;
  const turns: Promise<void>[] = [];

  const reply = (id: Id, result: unknown): void => send({ jsonrpc: '2.0', id, result });
  const fail = (id: Id | null, code: number, message: string, data?: object): void =>
    send({ jsonrpc: '2.0', id, error: { code, message, ...(data ? { data } : {}) } });
  const failWith = (id: Id, err: unknown): void => {
    const error = toBlackbearError(err);
    fail(id, RpcError.Blackbear, error.message, {
      code: error.code,
      ...(error.hint ? { hint: error.hint } : {}),
    });
  };

  const features = (): string[] => [
    ...PROTOCOL_FEATURES,
    ...(options.settings ? ['settings'] : []),
  ];
  const state = (s: Session) => ({
    model: s.agent.model,
    mode: s.agent.mode,
    modes: s.agent.modes,
    exec: s.agent.exec ? { label: s.agent.exec.label, level: s.agent.exec.level } : null,
    sessionId: s.recorder?.currentId ?? null,
    // Changes held until the running answer ends (ADR 0043).
    pending: s.agent.pendingChanges,
  });

  const initialize = async (id: Id, params: Record<string, unknown>): Promise<void> => {
    if (session)
      return reply(id, {
        protocolVersion: PROTOCOL_VERSION,
        version: runtime.version,
        workspace: runtime.io.cwd,
        features: features(),
        ...state(session),
      });
    // Questions are offered to the model only when the client can show them.
    const canAsk = record(record(params['capabilities']))['questions'] === true;
    try {
      telemetry = createTelemetry(runtime, deps);
      session = await createSession(
        runtime,
        options.provider ?? createProvider(runtime, deps, true, true),
        {
          ...options.sessionOptions,
          approvals,
          ...(canAsk ? { questions } : {}),
          telemetry,
        },
      );
    } catch (err) {
      return failWith(id, err);
    }
    settings = options.settings?.(session);
    const events = session.events;
    events.on('*', (event) => send({ jsonrpc: '2.0', method: 'event', params: event }));
    logger.info('serve.initialized', { data: { protocolVersion: PROTOCOL_VERSION } });
    reply(id, {
      protocolVersion: PROTOCOL_VERSION,
      version: runtime.version,
      workspace: runtime.io.cwd,
      resumedMessages: session.resumed?.messages.length ?? 0,
      messages: displayMessages(session.resumed?.messages ?? []),
      features: features(),
      ...state(session),
    });
  };

  const prompt = (id: Id, s: Session, text: string): void => {
    const controller = new AbortController();
    turn = controller;
    // The turn is over before the reply goes out, so the client may send the
    // next request (new conversation, mode) as soon as it has the reply.
    const finish = (): void => {
      if (turn === controller) turn = undefined;
    };
    const run = s.agent
      .runTurn(text, controller.signal)
      .then((result) => {
        finish();
        reply(id, {
          status: result.status,
          text: result.text,
          iterations: result.iterations,
          sessionId: s.recorder?.currentId ?? null,
          ...(result.error
            ? { error: { code: result.error.code, message: result.error.message } }
            : {}),
        });
      })
      .catch((err: unknown) => {
        finish();
        failWith(id, err);
      });
    turns.push(run);
  };

  /** Servers and models (ADR 0042). Changes wait for the open answer to end. */
  const settingsRequest = async (
    id: Id,
    method: string,
    params: Record<string, unknown>,
    s: Session,
  ): Promise<void> => {
    if (!settings) {
      return fail(id, RpcError.MethodNotFound, `이 흑곰은 ${method}를 지원하지 않습니다.`);
    }
    const text = (key: string): string | undefined => {
      const v = params[key];
      return typeof v === 'string' && v.trim() !== '' ? v.trim() : undefined;
    };
    const current = (): object => ({ servers: settings?.servers() ?? [], ...state(s) });
    if (method === 'servers') return reply(id, current());
    if (method === 'models') return reply(id, { models: await settings.models(), ...state(s) });
    if (method === 'config') return reply(id, { ...settings.config(), ...state(s) });
    if (method === 'usage') return reply(id, { rows: settings.statusRows(), ...state(s) });
    if (method === 'policy') {
      const view = settings.config();
      return reply(id, {
        text: settings.policyText(),
        adminRows: view.adminRows,
        paths: view.paths,
      });
    }
    // During an answer the agent holds server and model changes until it ends (ADR 0043).
    const signal = AbortSignal.timeout(300_000);
    switch (method) {
      case 'setConfig': {
        const key = text('key');
        const value = text('value');
        if (!key || !value) return fail(id, RpcError.InvalidParams, 'key와 value가 필요합니다.');
        const message = settings.setConfig(key, value);
        return reply(id, { message, ...settings.config(), ...state(s) });
      }
      case 'addServer': {
        const url = text('url');
        if (!url) return fail(id, RpcError.InvalidParams, 'url이 비어 있습니다.');
        const tokens = params['contextTokens'];
        const added = await settings.addServer(
          {
            url,
            ...(text('name') ? { name: text('name') } : {}),
            ...(text('model') ? { model: text('model') } : {}),
            ...(text('apiKeyEnv') ? { apiKeyEnv: text('apiKeyEnv') } : {}),
            ...(typeof tokens === 'number' && Number.isInteger(tokens) && tokens > 0
              ? { contextTokens: tokens }
              : {}),
          },
          signal,
        );
        return reply(id, { ...added, ...current() });
      }
      case 'useServer': {
        const name = text('name');
        if (!name) return fail(id, RpcError.InvalidParams, 'name이 비어 있습니다.');
        await settings.useServer(name, signal);
        return reply(id, current());
      }
      case 'removeServer': {
        const name = text('name');
        if (!name) return fail(id, RpcError.InvalidParams, 'name이 비어 있습니다.');
        settings.removeServer(name);
        return reply(id, current());
      }
      default: {
        const model = text('model');
        if (!model) return fail(id, RpcError.InvalidParams, 'model이 비어 있습니다.');
        const result = await settings.setModel(model, text('connection'));
        if (!result.ok) {
          throw new BlackbearError(ErrorCode.PolicyModelDenied, result.reason);
        }
        return reply(id, current());
      }
    }
  };

  /**
   * Skills and MCP servers (ADR 0042 stage 3): the same engine functions as
   * the terminal's /skill and /mcp. Skills from an address are shown first
   * (skillPreview) and put in place only by a separate skillAdd.
   */
  const panelRequest = async (
    id: Id,
    method: string,
    params: Record<string, unknown>,
    s: Session,
  ): Promise<void> => {
    const text = (key: string): string | undefined => {
      const v = params[key];
      return typeof v === 'string' && v.trim() !== '' ? v.trim() : undefined;
    };
    const fetchImpl = deps.fetch ?? fetch;
    const skillList = async (): Promise<object> => {
      await s.agent.refreshProject();
      const fromAddress = new Map(installedSkills(runtime).map((x) => [x.name, x.source.url]));
      return {
        skills: s.agent.skills.map((k) => ({
          name: k.name,
          source: k.source,
          description: k.description,
          ...(fromAddress.has(k.name) ? { url: fromAddress.get(k.name) } : {}),
        })),
      };
    };
    const changes = ['skillAdd', 'skillUpdate', 'skillRemove', 'mcpReconnect'];
    if (turn && changes.includes(method)) {
      return fail(id, RpcError.Busy, '응답 중에는 스킬이나 MCP 서버를 바꿀 수 없습니다.');
    }
    const signal = AbortSignal.timeout(120_000);
    switch (method) {
      case 'skills':
        return reply(id, await skillList());
      case 'skillPreview': {
        const url = text('url');
        if (!url) return fail(id, RpcError.InvalidParams, 'url이 비어 있습니다.');
        const preview = await previewSkills(runtime, url, fetchImpl);
        return reply(id, {
          skills: preview.skills.map((k) => ({
            name: k.name,
            description: k.description,
            files: k.files.length,
          })),
          conflicts: preview.conflicts,
        });
      }
      case 'skillAdd': {
        const url = text('url');
        if (!url) return fail(id, RpcError.InvalidParams, 'url이 비어 있습니다.');
        const names = await installSkills(runtime, url, fetchImpl);
        return reply(id, { added: names, ...(await skillList()) });
      }
      case 'skillUpdate': {
        const lines = await updateSkills(runtime, text('name'), fetchImpl);
        return reply(id, { lines, ...(await skillList()) });
      }
      case 'skillRemove': {
        const name = text('name');
        if (!name) return fail(id, RpcError.InvalidParams, 'name이 비어 있습니다.');
        await removeSkill(runtime, name);
        return reply(id, await skillList());
      }
      case 'mcp':
        return reply(id, { servers: s.mcp.status() });
      case 'mcpReconnect':
        return reply(id, { servers: await s.mcp.reconnect(s.tools, text('name')) });
      case 'mcpPrompts':
        return reply(id, { servers: await s.mcp.prompts(signal, text('server')) });
      default: {
        const server = text('server');
        const prompt = text('prompt');
        if (!server || !prompt) {
          return fail(id, RpcError.InvalidParams, 'server와 prompt가 필요합니다.');
        }
        const args: Record<string, string> = {};
        for (const [k, v] of Object.entries(record(params['args']))) {
          if (typeof v === 'string') args[k] = v;
        }
        return reply(id, { text: await s.mcp.promptText(server, prompt, args, signal) });
      }
    }
  };

  const handle = async (message: Message): Promise<void> => {
    const method = typeof message.method === 'string' ? message.method : undefined;
    const id = isId(message.id) ? message.id : undefined;
    if (message.jsonrpc !== '2.0') {
      return fail(id ?? null, RpcError.InvalidRequest, 'jsonrpc 2.0 메시지가 아닙니다.');
    }
    if (method === undefined) {
      // A response to one of our approval questions.
      if (id !== undefined) {
        const result = message.error === undefined ? message.result : null;
        if (ClientQuestions.owns(id)) questions.answer(id, result);
        else approvals.answer(id, result);
      }
      return;
    }
    const params = record(message.params);
    if (method === 'cancel') {
      turn?.abort();
      return;
    }
    if (id === undefined) return; // other notifications are ignored
    switch (method) {
      case 'initialize':
        return initialize(id, params);
      case 'shutdown':
        stopping = true;
        turn?.abort();
        return reply(id, {});
    }
    if (!session) return fail(id, RpcError.NotInitialized, 'initialize를 먼저 보내야 합니다.');
    switch (method) {
      case 'prompt': {
        const text = params['text'];
        if (typeof text !== 'string' || text.trim() === '') {
          return fail(id, RpcError.InvalidParams, 'text가 비어 있습니다.');
        }
        if (turn) return fail(id, RpcError.Busy, '이전 요청이 아직 끝나지 않았습니다.');
        return prompt(id, session, text);
      }
      case 'setMode': {
        const mode = params['mode'];
        if (typeof mode !== 'string' || !(AGENT_MODES as readonly string[]).includes(mode)) {
          return fail(id, RpcError.InvalidParams, `알 수 없는 모드입니다: ${String(mode)}`);
        }
        // During an answer the change waits for its end (ADR 0043; `pending` in the state).
        // Lowered to what the admin policy and the model profile allow, as in the TUI.
        // Moving into or out of research mode empties the conversation (ADR 0021 §8).
        const hadMessages = session.agent.conversation.length > 0;
        session.agent.setMode(mode as AgentMode);
        const conversationReset = hadMessages && session.agent.conversation.length === 0;
        return reply(id, { ...state(session), conversationReset });
      }
      case 'status':
        return reply(id, state(session));
      case 'newSession':
        if (turn) return fail(id, RpcError.Busy, '응답 중에는 새 대화를 시작할 수 없습니다.');
        if (session.recorder) session.recorder.startNew();
        else session.agent.conversation.clear();
        // As /new in the terminal: "for this session" approvals end with the conversation.
        session.agent.resetApprovals();
        return reply(id, state(session));
      case 'sessions': {
        const recorder = session.recorder;
        if (!recorder) return reply(id, { persistence: false, sessions: [] });
        const list = recorder.list(params['all'] === true, 50);
        return reply(id, {
          persistence: true,
          sessions: list.map((s) => ({
            id: s.id,
            title: s.title,
            preview: s.preview,
            updatedAt: s.updatedAt.toISOString(),
            messageCount: s.messageCount,
            model: s.model,
            sameWorkspace: s.sameWorkspace,
            current: s.id === recorder.currentId,
          })),
        });
      }
      case 'resume': {
        const target = params['id'];
        if (typeof target !== 'string' || target.trim() === '') {
          return fail(id, RpcError.InvalidParams, 'id가 비어 있습니다.');
        }
        if (turn) return fail(id, RpcError.Busy, '응답 중에는 다른 대화를 열 수 없습니다.');
        if (!session.recorder) {
          throw new BlackbearError(ErrorCode.SessionStoreFailed, '대화 저장이 꺼져 있습니다.');
        }
        // The mode stays as it is, as in the terminal's /resume, except that research
        // and workspace conversations reopen in their own kind of mode (ADR 0021 §8).
        const loaded = session.recorder.resume(target);
        session.agent.resetApprovals();
        return reply(id, { ...state(session), messages: displayMessages(loaded.messages) });
      }
      case 'servers':
      case 'addServer':
      case 'useServer':
      case 'removeServer':
      case 'models':
      case 'setModel':
      case 'config':
      case 'setConfig':
      case 'policy':
      case 'usage':
        return settingsRequest(id, method, params, session);
      case 'skills':
      case 'skillPreview':
      case 'skillAdd':
      case 'skillUpdate':
      case 'skillRemove':
      case 'mcp':
      case 'mcpReconnect':
      case 'mcpPrompts':
      case 'mcpPrompt':
        // Skill and MCP failures are written for the person (as /skill and /mcp print them).
        return panelRequest(id, method, params, session).catch((err: unknown) => {
          if (err instanceof Error && !(err instanceof BlackbearError)) {
            throw new BlackbearError(ErrorCode.ToolFailed, err.message, { cause: err });
          }
          throw err;
        });
      default:
        return fail(id, RpcError.MethodNotFound, `알 수 없는 메서드입니다: ${method}`);
    }
  };

  try {
    for await (const line of input) {
      if (line.trim() === '') continue;
      let message: Message;
      try {
        message = record(JSON.parse(line)) as Message;
      } catch {
        fail(null, RpcError.ParseError, 'JSON으로 읽을 수 없는 줄입니다.');
        continue;
      }
      try {
        await handle(message);
      } catch (err) {
        const error = toBlackbearError(err);
        logger.error('serve.request_failed', { code: error.code });
        if (isId(message.id)) failWith(message.id, error);
      }
      if (stopping) break;
    }
  } finally {
    turn?.abort();
    approvals.refuseAll();
    questions.refuseAll();
    await Promise.allSettled(turns);
    session?.close();
    await telemetry?.shutdown();
  }
  return 0;
}
