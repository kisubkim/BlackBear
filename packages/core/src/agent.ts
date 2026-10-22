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
import { HARD_MAX_ITERATIONS, recordAudit } from '@blackbear/policy';
import type { EffectivePolicy } from '@blackbear/policy';
import type { Conversation } from './conversation.js';
import type { EventDispatcher, TurnStatus } from './events.js';
import type { ToolCall, ToolSpec } from './messages.js';
import type { LlmProvider, Usage } from './provider.js';
import type { ToolRegistry } from './tools.js';

export interface AgentOptions {
  provider: LlmProvider;
  model: string;
  tools: ToolRegistry;
  policy: EffectivePolicy;
  events: EventDispatcher;
  logger?: Logger;
  /** Capped by the policy and HARD_MAX_ITERATIONS. One iteration = one model call. */
  maxIterations: number;
  /** Wall-clock limit for a whole turn, including tool calls. */
  turnTimeoutMs: number;
  maxContextChars: number;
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
 * The loop never executes shell commands: no such tool exists in Phase 1 and
 * the policy refuses any tool declaring `shell.exec`.
 */
export class Agent {
  private readonly logger: Logger;
  readonly maxIterations: number;

  constructor(
    readonly conversation: Conversation,
    private readonly options: AgentOptions,
  ) {
    this.logger = options.logger ?? Logger.silent();
    this.maxIterations = Math.max(
      1,
      Math.min(options.maxIterations, options.policy.agent.maxIterations, HARD_MAX_ITERATIONS),
    );
  }

  async runTurn(input: string, signal?: AbortSignal): Promise<TurnResult> {
    const { events, provider, policy } = this.options;
    const opId = newOperationId('turn');
    const deadline = withDeadline(signal, this.options.turnTimeoutMs);
    const toolSpecs: ToolSpec[] = provider.supportsTools
      ? this.options.tools.allowedSpecs(policy)
      : [];
    const usage: Usage = { promptTokens: 0, completionTokens: 0 };
    let iterations = 0;
    let text = '';

    events.emit({ type: 'turn_start', opId });
    this.logger.info('agent.turn_start', {
      opId,
      data: { provider: provider.id, model: this.options.model, toolCount: toolSpecs.length },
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
      while (iterations < this.maxIterations) {
        iterations++;
        const checkpoint = this.conversation.length;
        events.emit({
          type: 'iteration_start',
          opId,
          iteration: iterations,
          maxIterations: this.maxIterations,
        });

        text = '';
        const calls: ToolCall[] = [];
        try {
          const request = {
            model: this.options.model,
            messages: this.conversation.contextWindow(this.options.maxContextChars),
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
            const content = await this.executeTool(call, opId, deadline.signal);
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
          `최대 반복 횟수(${this.maxIterations})에 도달해 턴을 종료했습니다.`,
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
  private async executeTool(call: ToolCall, opId: string, signal: AbortSignal): Promise<string> {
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
    const decision = tools.check(tool, policy);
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
