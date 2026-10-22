// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import {
  BlackbearError,
  ErrorCode,
  newOperationId,
  toBlackbearError,
  withDeadline,
} from '@blackbear/shared';
import { Logger } from '@blackbear/telemetry';
import {
  HARD_MAX_ITERATIONS,
  effectiveMode,
  fallbackProfile,
  modelProfileFor,
  recordAudit,
} from '@blackbear/policy';
import type { AgentMode, EffectivePolicy, ModelProfile, ToolContextScope } from '@blackbear/policy';
import { ContextManager, estimateToolSpecTokens } from './context/context-manager.js';
import type { Conversation } from './context/conversation.js';
import type { EventDispatcher, TurnStatus } from './events.js';
import type { LlmProvider, ToolCall, ToolSpec, Usage } from '@blackbear/providers';
import type { ToolRegistry } from '@blackbear/tools';

export interface AgentOptions {
  provider: LlmProvider;
  model: string;
  /** Requested mode; lowered to what the model profile and build allow. */
  mode?: AgentMode;
  tools: ToolRegistry;
  policy: EffectivePolicy;
  events: EventDispatcher;
  logger?: Logger;
  /** Capped by the policy, the model profile and HARD_MAX_ITERATIONS. One iteration = one model call. */
  maxIterations: number;
  /** Wall-clock limit for a whole turn, including tool calls. */
  turnTimeoutMs: number;
  /** Character budget used when the server context window is unknown. */
  maxContextChars: number;
  /** Server context window in tokens; enables token budgeting. */
  contextTokens?: number | undefined;
  workspaceRoot: string;
  temperature?: number | undefined;
  maxTokens?: number | undefined;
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
  readonly context: ContextManager;
  private currentModel: string;
  private requestedMode: AgentMode;

  constructor(
    readonly conversation: Conversation,
    private readonly options: AgentOptions,
  ) {
    this.logger = options.logger ?? Logger.silent();
    this.currentModel = options.model;
    this.requestedMode = options.mode ?? 'ask';
    this.context = new ContextManager({
      maxChars: options.maxContextChars,
      contextTokens: options.contextTokens,
      reserveOutputTokens: options.maxTokens,
    });
  }

  get model(): string {
    return this.currentModel;
  }

  setModel(model: string): void {
    this.currentModel = model;
  }

  /** Security profile of the current model. */
  get profile(): ModelProfile {
    const { policy } = this.options;
    return modelProfileFor(this.currentModel, policy) ?? fallbackProfile(policy);
  }

  /** Mode actually in effect (the requested mode, lowered if necessary). */
  get mode(): AgentMode {
    return effectiveMode(this.requestedMode, this.profile);
  }

  /** Requests a mode and returns the mode that is actually in effect. */
  setMode(mode: AgentMode): AgentMode {
    this.requestedMode = mode;
    return this.mode;
  }

  get maxIterations(): number {
    const limits = [
      this.options.maxIterations,
      this.options.policy.agent.maxIterations,
      this.profile.maxIterations,
      HARD_MAX_ITERATIONS,
    ];
    return Math.max(1, Math.min(...limits));
  }

  private scope(): ToolContextScope {
    return { profile: this.profile, mode: this.mode };
  }

  async runTurn(input: string, signal?: AbortSignal): Promise<TurnResult> {
    const { events, provider, policy } = this.options;
    const opId = newOperationId('turn');
    const deadline = withDeadline(signal, this.options.turnTimeoutMs);
    const scope = this.scope();
    const model = this.currentModel;
    const maxIterations = this.maxIterations;
    const toolSpecs: ToolSpec[] = provider.supportsTools
      ? this.options.tools.allowedSpecs(policy, scope)
      : [];
    const toolTokens = estimateToolSpecTokens(toolSpecs);
    const usage: Usage = { promptTokens: 0, completionTokens: 0 };
    let trimmedReported = false;
    let iterations = 0;
    let text = '';

    events.emit({ type: 'turn_start', opId });
    this.logger.info('agent.turn_start', {
      opId,
      data: { provider: provider.id, model, mode: scope.mode, toolCount: toolSpecs.length },
    });
    this.conversation.append({ role: 'user', content: input });

    const finish = (status: TurnStatus, error?: BlackbearError): TurnResult => {
      if (error) {
        // The hint (sanitized server text) is for the screen only; it is not logged.
        const message = error.hint
          ? `${error.message} - 서버 메시지: ${error.hint}`
          : error.message;
        events.emit({ type: 'error', opId, code: error.code, message });
      }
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
      while (iterations < maxIterations) {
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
            ...(this.options.maxTokens === undefined ? {} : { maxTokens: this.options.maxTokens }),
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

          for (const call of calls) {
            if (deadline.signal.aborted)
              throw new BlackbearError(ErrorCode.AgentCancelled, '중단됨');
            const content = await this.executeTool(call, opId, deadline.signal, scope);
            this.conversation.append({
              role: 'tool',
              toolCallId: call.id,
              name: call.name,
              content,
            });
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
      return finish(
        'max_iterations',
        new BlackbearError(
          ErrorCode.AgentMaxIterations,
          `최대 반복 횟수(${maxIterations})에 도달해 턴을 종료했습니다.`,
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
      deadline.dispose();
    }
  }

  /** Runs one tool call after an explicit permission check. Failures become tool results, not turn errors. */
  private async executeTool(
    call: ToolCall,
    opId: string,
    signal: AbortSignal,
    scope: ToolContextScope,
  ): Promise<string> {
    const { events, tools, policy } = this.options;
    events.emit({ type: 'tool_call', opId, callId: call.id, toolName: call.name });

    const tool = tools.get(call.name);
    if (!tool) {
      recordAudit(
        this.logger,
        { type: 'tool.denied', tool: call.name, callId: call.id, reason: 'unknown_tool' },
        opId,
      );
      events.emit({
        type: 'tool_denied',
        opId,
        callId: call.id,
        toolName: call.name,
        reason: 'unknown_tool',
      });
      return `오류 [${ErrorCode.ToolNotFound}]: 존재하지 않는 도구입니다.`;
    }
    const decision = tools.check(tool, policy, scope);
    if (!decision.allowed) {
      recordAudit(
        this.logger,
        { type: 'tool.denied', tool: call.name, callId: call.id, reason: decision.reason },
        opId,
      );
      events.emit({
        type: 'tool_denied',
        opId,
        callId: call.id,
        toolName: call.name,
        reason: decision.reason,
      });
      return `오류 [${ErrorCode.PolicyToolDenied}]: 정책에 의해 이 도구 실행이 거부되었습니다.`;
    }
    recordAudit(this.logger, { type: 'tool.allowed', tool: call.name, callId: call.id }, opId);

    let args: unknown;
    try {
      args = JSON.parse(call.arguments === '' ? '{}' : call.arguments);
    } catch {
      events.emit({
        type: 'tool_result',
        opId,
        callId: call.id,
        toolName: call.name,
        ok: false,
        summary: ErrorCode.ToolArgsInvalid,
      });
      return `오류 [${ErrorCode.ToolArgsInvalid}]: 인자가 올바른 JSON이 아닙니다.`;
    }

    try {
      const output = await tool.execute(args, {
        signal,
        workspaceRoot: this.options.workspaceRoot,
        opId,
      });
      events.emit({
        type: 'tool_result',
        opId,
        callId: call.id,
        toolName: call.name,
        ok: true,
        summary: `${output.length}자`,
      });
      return output;
    } catch (err) {
      if (signal.aborted) throw err;
      const error = toBlackbearError(err, ErrorCode.ToolFailed);
      this.logger.warn('agent.tool_failed', { opId, code: error.code, data: { tool: call.name } });
      events.emit({
        type: 'tool_result',
        opId,
        callId: call.id,
        toolName: call.name,
        ok: false,
        summary: error.code,
      });
      return `오류 [${error.code}]: ${error.message}`;
    }
  }
}
