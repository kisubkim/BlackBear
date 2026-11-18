// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { BlackbearError, ErrorCode } from '@blackbear/shared';
import type { ApprovalPort } from '@blackbear/policy';
import { recordAudit } from '@blackbear/policy';
import type { Usage } from '@blackbear/providers';
import type { Logger } from '@blackbear/telemetry';
import type { DelegatePort, DelegateResult, DelegateTask } from '@blackbear/tools';
import { EventDispatcher } from './events.js';
import type { TurnStatus } from './events.js';

/**
 * Sub-agents for delegate_tasks (ADR 0024): each task runs in a fresh agent
 * with read and web tools only, at most `maxParallel` at a time on the same
 * LLM server. The agent loop builds the sub-agents (agent.ts); this module
 * runs them, forwards what the screen needs and puts the answers together.
 */

/** The sub-agent's own instructions, before the project files and the task. */
export const SUBAGENT_SYSTEM = [
  '당신은 주 에이전트가 맡긴 하위 작업 하나를 처리하는 조사 담당 에이전트입니다.',
  '- 맡은 작업만 하세요. 사용자와 대화하지 않고, 이전 대화도 모릅니다.',
  '- 읽기·검색 도구(켜져 있으면 웹 검색)만 쓸 수 있습니다. 파일을 고치거나 명령을 실행할 수 없습니다.',
  '- 추측하지 말고 도구로 확인한 것을 근거로 답하세요. 근거는 파일 경로와 줄(또는 웹 주소)로 적으세요.',
  '- 마지막 답변이 주 에이전트에게 그대로 전달됩니다. 결론부터 간결하게, 확인하지 못한 것은 그렇다고 쓰세요.',
].join('\n');

/** A write task's prompt (ADR 0026): it edits a copy, the agent decides what goes in. */
export const SUBAGENT_WRITE_SYSTEM = [
  '당신은 주 에이전트가 맡긴 하위 작업 하나를 처리하는 수정 담당 에이전트입니다.',
  '- 맡은 작업만 하세요. 사용자와 대화하지 않고, 이전 대화도 모릅니다.',
  '- 작업 폴더의 복사본에서 일합니다. 읽기·검색 도구와 파일 고치기(edit_file)·만들기(create_file)를 쓸 수 있고, 명령은 실행할 수 없습니다.',
  '- 고친 파일은 주 에이전트가 diff를 보고 사용자 승인을 거쳐 작업 폴더에 적용합니다. 파일 삭제는 적용되지 않습니다.',
  '- 고치기 전에 파일을 읽고, 맡은 범위 밖의 파일은 건드리지 마세요.',
  '- 마지막 답변에 무엇을 왜 바꿨는지, 확인하지 못한 것은 무엇인지 간결하게 적으세요.',
].join('\n');

/** Longest answer of one sub-agent passed back to the agent. */
export const SUBAGENT_SUMMARY_MAX_CHARS = 8_000;

/** Runs `work` for every item, at most `limit` at a time; results keep the input order. */
export async function mapLimited<T, R>(
  items: readonly T[],
  limit: number,
  work: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const lane = async (): Promise<void> => {
    while (next < items.length) {
      const index = next++;
      results[index] = await work(items[index] as T, index);
    }
  };
  const lanes = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, () => lane());
  await Promise.all(lanes);
  return results;
}

/** One approval question at a time: sub-agents running side by side wait in line. */
export function serialApprovals(port: ApprovalPort): ApprovalPort {
  let line: Promise<unknown> = Promise.resolve();
  return {
    interactive: port.interactive,
    request: (request, signal) => {
      const turn = line.then(() => port.request(request, signal));
      line = turn.catch(() => undefined);
      return turn;
    },
  };
}

/** Questions of one sub-agent carry its task, so the person knows who asks. */
export function labeledApprovals(port: ApprovalPort, label: string): ApprovalPort {
  return {
    interactive: port.interactive,
    request: (request, signal) =>
      port.request(
        {
          ...request,
          summary: `[${label}] ${request.summary}`,
          ...(request.details
            ? { details: { ...request.details, title: `[${label}] ${request.details.title}` } }
            : {}),
        },
        signal,
      ),
  };
}

/** What one sub-agent's turn ended with. */
export interface SubagentOutcome {
  opId: string;
  status: TurnStatus;
  text: string;
  iterations: number;
  usage?: Usage;
  errorMessage?: string;
  /** A writing task's changes (ADR 0026). */
  changeSet?: string;
  changes?: { path: string; kind: string; added: number; removed: number }[];
  /** Said to the agent with the answer (e.g. why a writing task only read). */
  note?: string;
}

export interface DelegatorOptions {
  maxParallel: number;
  maxTasks: number;
  /** Model the sub-agents use (for the audit record). */
  model: string;
  /** The agent's dispatcher: progress goes there. */
  events: EventDispatcher;
  /** The agent's approval port; sub-agents' questions are queued through it. */
  approvals: ApprovalPort;
  logger: Logger;
  /** Builds and runs one sub-agent with these events and approvals. */
  runOne(
    task: DelegateTask,
    io: { events: EventDispatcher; approvals: ApprovalPort },
    signal: AbortSignal,
  ): Promise<SubagentOutcome>;
  /** Adds a sub-agent's token use to the running turn. */
  addUsage(usage: Usage): void;
}

function clip(text: string): string {
  if (text.length <= SUBAGENT_SUMMARY_MAX_CHARS) return text;
  return `${text.slice(0, SUBAGENT_SUMMARY_MAX_CHARS)}\n…(길어서 잘림)`;
}

export function createDelegator(options: DelegatorOptions): DelegatePort {
  return {
    maxTasks: options.maxTasks,
    run: async (tasks, { signal, opId, callId }) => {
      const total = tasks.length;
      const approvals = serialApprovals(options.approvals);
      options.logger.info('agent.subagents_start', {
        opId,
        data: { callId, tasks: total, parallel: Math.min(total, options.maxParallel) },
      });
      const results = await mapLimited(
        tasks,
        options.maxParallel,
        async (task, index): Promise<DelegateResult> => {
          if (signal.aborted) {
            return { title: task.title, status: 'cancelled', summary: '', iterations: 0 };
          }
          const { events } = options;
          events.emit({ type: 'subagent_start', opId, callId, index, total, title: task.title });
          // Only what the screen needs crosses over; the sub-agent's text stream does not.
          const child = new EventDispatcher();
          let iteration = 0;
          child.on('iteration_start', (e) => {
            iteration = e.iteration;
            events.emit({ type: 'subagent_step', opId, callId, index, iteration });
          });
          child.on('tool_call', (e) =>
            events.emit({
              type: 'subagent_step',
              opId,
              callId,
              index,
              iteration,
              toolName: e.toolName,
              summary: e.summary,
            }),
          );
          let outcome: SubagentOutcome;
          try {
            outcome = await options.runOne(
              task,
              {
                events: child,
                approvals: labeledApprovals(
                  approvals,
                  `하위 작업 ${index + 1}/${total}: ${task.title}`,
                ),
              },
              signal,
            );
          } catch (err) {
            outcome = {
              opId: '',
              status: 'error',
              text: '',
              iterations: iteration,
              errorMessage: err instanceof Error ? err.message : String(err),
            };
          }
          if (outcome.usage) options.addUsage(outcome.usage);
          events.emit({
            type: 'subagent_end',
            opId,
            callId,
            index,
            status: outcome.status,
            iterations: outcome.iterations,
            ...(outcome.usage ? { usage: outcome.usage } : {}),
          });
          recordAudit(
            options.logger,
            {
              type: 'agent.subagent',
              callId,
              index,
              total,
              status: outcome.status,
              iterations: outcome.iterations,
              model: options.model,
            },
            opId,
          );
          options.logger.info('agent.subagent_end', {
            opId,
            data: {
              callId,
              index,
              subOpId: outcome.opId,
              status: outcome.status,
              iterations: outcome.iterations,
            },
          });
          const text = outcome.text.trim();
          const summary =
            outcome.status === 'completed'
              ? text
              : [text, outcome.errorMessage ? `(멈춘 이유: ${outcome.errorMessage})` : '']
                  .filter((s) => s !== '')
                  .join('\n');
          return {
            title: task.title,
            status: outcome.status,
            summary: clip(outcome.note ? `(${outcome.note})\n${summary}` : summary),
            iterations: outcome.iterations,
            ...(outcome.changeSet ? { changeSet: outcome.changeSet } : {}),
            ...(outcome.changes ? { changes: outcome.changes } : {}),
          };
        },
      );
      // A cancelled turn ends here, not with the model reading half the results.
      if (signal.aborted) throw new BlackbearError(ErrorCode.AgentCancelled, '중단됨');
      return results;
    },
  };
}
