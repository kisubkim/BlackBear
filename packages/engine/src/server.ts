// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { AGENT_MODES } from '@blackbear/policy';
import type { AgentMode, ApprovalAnswer, ApprovalPort, ApprovalRequest } from '@blackbear/policy';
import { toBlackbearError } from '@blackbear/shared';
import type { Telemetry } from '@blackbear/telemetry';
import { createProvider, createTelemetry } from './runtime.js';
import type { ProviderSetup, Runtime, RuntimeDeps } from './runtime.js';
import { createSession } from './session.js';
import type { Session, SessionOptions } from './session.js';

/**
 * Editor protocol (ADR 0017): JSON-RPC 2.0, one message per line, over the
 * process's stdin/stdout. The client (a VS Code extension) starts
 * `blackbear serve --stdio`; the engine, the admin policy and the isolation
 * are the installed Blackbear's, exactly as in the terminal.
 */
export const PROTOCOL_VERSION = 1;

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

/** Runs the editor protocol until the input ends or the client asks to shut down. */
export async function serve(options: ServeOptions): Promise<number> {
  const { runtime, input, write } = options;
  const deps = options.deps ?? {};
  const { logger } = runtime;
  const send = (message: object): void => write(JSON.stringify(message));
  const approvals = new ClientApprovals(send);
  let session: Session | undefined;
  let telemetry: Telemetry | undefined;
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

  const state = (s: Session) => ({
    model: s.agent.model,
    mode: s.agent.mode,
    modes: s.agent.modes,
    exec: s.agent.exec ? { label: s.agent.exec.label, level: s.agent.exec.level } : null,
    sessionId: s.recorder?.currentId ?? null,
  });

  const initialize = async (id: Id): Promise<void> => {
    if (session)
      return reply(id, {
        protocolVersion: PROTOCOL_VERSION,
        version: runtime.version,
        workspace: runtime.io.cwd,
        ...state(session),
      });
    try {
      telemetry = createTelemetry(runtime, deps);
      session = await createSession(runtime, options.provider ?? createProvider(runtime, deps), {
        ...options.sessionOptions,
        approvals,
        telemetry,
      });
    } catch (err) {
      return failWith(id, err);
    }
    const events = session.events;
    events.on('*', (event) => send({ jsonrpc: '2.0', method: 'event', params: event }));
    logger.info('serve.initialized', { data: { protocolVersion: PROTOCOL_VERSION } });
    reply(id, {
      protocolVersion: PROTOCOL_VERSION,
      version: runtime.version,
      workspace: runtime.io.cwd,
      resumedMessages: session.resumed?.messages.length ?? 0,
      ...state(session),
    });
  };

  const prompt = (id: Id, s: Session, text: string): void => {
    const controller = new AbortController();
    turn = controller;
    const run = s.agent
      .runTurn(text, controller.signal)
      .then((result) => {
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
      .catch((err: unknown) => failWith(id, err))
      .finally(() => {
        if (turn === controller) turn = undefined;
      });
    turns.push(run);
  };

  const handle = async (message: Message): Promise<void> => {
    const method = typeof message.method === 'string' ? message.method : undefined;
    const id = isId(message.id) ? message.id : undefined;
    if (message.jsonrpc !== '2.0') {
      return fail(id ?? null, RpcError.InvalidRequest, 'jsonrpc 2.0 메시지가 아닙니다.');
    }
    if (method === undefined) {
      // A response to one of our approval questions.
      if (id !== undefined)
        approvals.answer(id, message.error === undefined ? message.result : null);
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
        return initialize(id);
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
        if (turn) return fail(id, RpcError.Busy, '응답 중에는 모드를 바꿀 수 없습니다.');
        // Lowered to what the admin policy and the model profile allow, as in the TUI.
        session.agent.setMode(mode as AgentMode);
        return reply(id, state(session));
      }
      case 'status':
        return reply(id, state(session));
      case 'newSession':
        if (turn) return fail(id, RpcError.Busy, '응답 중에는 새 대화를 시작할 수 없습니다.');
        if (session.recorder) session.recorder.startNew();
        else session.agent.conversation.clear();
        return reply(id, state(session));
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
    await Promise.allSettled(turns);
    session?.close();
    await telemetry?.shutdown();
  }
  return 0;
}
