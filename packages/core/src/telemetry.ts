// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import type { SpanHandle, Telemetry } from '@blackbear/telemetry';
import type { EventDispatcher } from './events.js';

/**
 * Turns agent events into spans and metrics (ADR 0011). Only fields that are
 * names, codes, counts or times are taken from the events; their text
 * (answers, tool summaries and output) is never read.
 */
export interface TelemetryContext {
  /** Model, mode and provider at the start of a turn. */
  current(): { model: string; mode: string; provider: string };
  /**
   * Whether a tool name is one of Blackbear's own. A name the model made up is
   * reported as "unknown", since it is model output.
   */
  knownTool(name: string): boolean;
}

interface TurnState {
  span: SpanHandle;
  startMs: number;
  attrs: { 'bb.model': string; 'bb.mode': string; 'bb.provider': string };
  iterationStartMs: number | null;
  firstToken: boolean;
  /** Time spent waiting for and receiving model responses in this turn. */
  llmMs: number;
  errorCode?: string;
  tools: Map<string, { span: SpanHandle; startMs: number; name: string }>;
}

export function recordAgentTelemetry(
  events: EventDispatcher,
  telemetry: Telemetry,
  context: TelemetryContext,
): () => void {
  const turns = new Map<string, TurnState>();
  const toolName = (name: string): string => (context.knownTool(name) ? name : 'unknown');

  return events.on('*', (event) => {
    // Changes applied after a turn belong to no turn (ADR 0043).
    if (event.type === 'changes_applied') return;
    const now = telemetry.now();
    if (event.type === 'turn_start') {
      const c = context.current();
      const attrs = { 'bb.model': c.model, 'bb.mode': c.mode, 'bb.provider': c.provider };
      turns.set(event.opId, {
        span: telemetry.startSpan('bb.turn', attrs),
        startMs: now,
        attrs,
        iterationStartMs: null,
        firstToken: false,
        llmMs: 0,
        tools: new Map(),
      });
      return;
    }
    const turn = turns.get(event.opId);
    if (!turn) return;
    switch (event.type) {
      case 'iteration_start':
        turn.iterationStartMs = now;
        turn.firstToken = false;
        return;
      case 'assistant_delta':
        if (!turn.firstToken && turn.iterationStartMs !== null) {
          turn.firstToken = true;
          telemetry.record('bb.llm.ttft', now - turn.iterationStartMs, turn.attrs);
        }
        return;
      case 'assistant_message':
        if (turn.iterationStartMs !== null) {
          const ms = now - turn.iterationStartMs;
          turn.llmMs += ms;
          telemetry.record('bb.llm.duration', ms, turn.attrs);
          turn.iterationStartMs = null;
        }
        return;
      case 'tool_call': {
        const name = toolName(event.toolName);
        turn.tools.set(event.callId, {
          span: telemetry.startSpan('bb.tool', { 'bb.tool.name': name }, turn.span),
          startMs: now,
          name,
        });
        return;
      }
      case 'tool_result': {
        const call = turn.tools.get(event.callId);
        if (!call) return;
        turn.tools.delete(event.callId);
        telemetry.record('bb.tool.duration', now - call.startMs, {
          'bb.tool.name': call.name,
          'bb.tool.ok': event.ok,
        });
        call.span.end(event.ok ? 'ok' : 'error', { 'bb.tool.ok': event.ok });
        return;
      }
      case 'tool_denied': {
        const name = toolName(event.toolName);
        telemetry.count('bb.policy.denials', 1, {
          'bb.tool.name': name,
          'bb.reason': event.reason,
        });
        const call = turn.tools.get(event.callId);
        if (call) {
          turn.tools.delete(event.callId);
          call.span.end('error', { 'bb.status': 'denied', 'bb.reason': event.reason });
        }
        return;
      }
      case 'error':
        turn.errorCode = event.code;
        return;
      case 'turn_end': {
        turns.delete(event.opId);
        for (const call of turn.tools.values())
          call.span.end('unset', { 'bb.status': event.status });
        const prompt = event.usage?.promptTokens ?? 0;
        const completion = event.usage?.completionTokens ?? 0;
        const status = { ...turn.attrs, 'bb.status': event.status };
        telemetry.count('bb.turns', 1, status);
        telemetry.record('bb.turn.duration', now - turn.startMs, status);
        if (prompt > 0)
          telemetry.count('bb.llm.tokens', prompt, { ...turn.attrs, 'bb.token.type': 'prompt' });
        if (completion > 0) {
          telemetry.count('bb.llm.tokens', completion, {
            ...turn.attrs,
            'bb.token.type': 'completion',
          });
          if (turn.llmMs > 0)
            telemetry.record('bb.llm.output_rate', completion / (turn.llmMs / 1000), turn.attrs);
        }
        turn.span.end(
          event.status === 'completed' ? 'ok' : event.status === 'cancelled' ? 'unset' : 'error',
          {
            'bb.status': event.status,
            'bb.iterations': event.iterations,
            'bb.tokens.prompt': prompt,
            'bb.tokens.completion': completion,
            'bb.error.code': turn.errorCode,
          },
        );
        return;
      }
      default:
        return;
    }
  });
}
