// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import type { ErrorCode } from '@blackbear/shared';
import type { AgentMode, ApprovalOutcome, ChangePreview, ToolDenyReason } from '@blackbear/policy';

/** Why a tool call did not run: a permission check, an unknown name, or the approval step. */
export type ToolDeniedReason =
  | ToolDenyReason
  | 'unknown_tool'
  | 'approval_policy'
  | 'approval_user'
  | 'approval_non_interactive'
  /** Web tools while search is off for the session (/search). */
  | 'web_off'
  /** ask_user where nobody can answer (one-shot ask, editor without question support). */
  | 'ask_unavailable';
import type { Usage } from '@blackbear/providers';

export type TurnStatus =
  | 'completed'
  | 'cancelled'
  | 'timeout'
  | 'max_iterations'
  /** No progress: the same action and result again, a ping-pong, or a run of failures. */
  | 'stuck'
  | 'error';

export type AgentEvent =
  | { type: 'turn_start'; opId: string }
  | {
      type: 'iteration_start';
      opId: string;
      iteration: number;
      /** The model-call limit of this request; null = not counted (ADR 0020). */
      maxIterations: number | null;
    }
  | { type: 'assistant_delta'; opId: string; delta: string }
  | { type: 'assistant_message'; opId: string; text: string; toolCallCount: number }
  | {
      type: 'tool_call';
      opId: string;
      callId: string;
      toolName: string;
      /** Display-only description of the call (e.g. a path); never logged. */
      summary: string;
    }
  | {
      type: 'tool_result';
      opId: string;
      callId: string;
      toolName: string;
      ok: boolean;
      summary: string;
      /** Display-only preview of the result (after secret masking); never logged. */
      detail: string;
      /** Secret-looking values replaced before the result went to the model. */
      masked: number;
    }
  | {
      type: 'tool_denied';
      opId: string;
      callId: string;
      toolName: string;
      reason: ToolDeniedReason;
    }
  | {
      type: 'file_changed';
      opId: string;
      callId: string;
      toolName: string;
      /** The change as written (display only; never logged). */
      preview: ChangePreview;
      /** Who let it through: the user, a session approval, or the approval mode ("auto"). */
      by: Extract<ApprovalOutcome, { allowed: true }>['by'];
    }
  | {
      type: 'context_trimmed';
      opId: string;
      /** Oldest history messages left out of this request. */
      droppedMessages: number;
      estimatedTokens: number;
    }
  | { type: 'error'; opId: string; code: ErrorCode; message: string }
  /** A sub-agent of a delegate_tasks call started (ADR 0024). `index` counts from 0. */
  | {
      type: 'subagent_start';
      opId: string;
      callId: string;
      index: number;
      total: number;
      /** The task's short name from the model (display only; never logged). */
      title: string;
    }
  /** What a sub-agent is doing: a new model call, or a tool it called (display only). */
  | {
      type: 'subagent_step';
      opId: string;
      callId: string;
      index: number;
      iteration: number;
      toolName?: string;
      summary?: string;
    }
  | {
      type: 'subagent_end';
      opId: string;
      callId: string;
      index: number;
      status: TurnStatus;
      iterations: number;
      usage?: Usage;
    }
  | {
      type: 'turn_end';
      opId: string;
      status: TurnStatus;
      iterations: number;
      usage?: Usage;
    }
  | {
      /**
       * Model, mode or server changes asked for during a turn, applied once it
       * ended (ADR 0043). `conversationReset`: the mode change emptied the
       * conversation (into or out of research mode).
       */
      type: 'changes_applied';
      model?: string;
      mode?: AgentMode;
      server?: string;
      conversationReset: boolean;
    };

export type AgentEventType = AgentEvent['type'];
export type AgentEventOf<T extends AgentEventType> = Extract<AgentEvent, { type: T }>;

type Handler<E> = (event: E) => void;

/**
 * Synchronous, typed event dispatcher. Handlers run in registration order; a
 * throwing handler is isolated and reported to `onHandlerError` so one broken
 * renderer cannot abort an agent turn.
 */
export class EventDispatcher {
  private readonly handlers = new Map<AgentEventType | '*', Set<Handler<AgentEvent>>>();

  constructor(
    private readonly onHandlerError: (error: unknown, event: AgentEvent) => void = () => undefined,
  ) {}

  on<T extends AgentEventType>(type: T, handler: Handler<AgentEventOf<T>>): () => void;
  on(type: '*', handler: Handler<AgentEvent>): () => void;
  on(type: AgentEventType | '*', handler: Handler<never>): () => void {
    const h = handler as Handler<AgentEvent>;
    let set = this.handlers.get(type);
    if (!set) {
      set = new Set();
      this.handlers.set(type, set);
    }
    set.add(h);
    return () => {
      set.delete(h);
    };
  }

  emit(event: AgentEvent): void {
    const specific = this.handlers.get(event.type);
    const wildcard = this.handlers.get('*');
    for (const handler of [...(specific ?? []), ...(wildcard ?? [])]) {
      try {
        handler(event);
      } catch (error) {
        this.onHandlerError(error, event);
      }
    }
  }
}
