// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { BlackbearError, ErrorCode } from '@blackbear/shared';
import { asArgs } from './fs-tools.js';
import type { Tool } from './tools.js';
import { argsError } from './workspace.js';

/**
 * delegate_tasks (ADR 0024): the agent hands independent pieces of work to
 * read-only sub-agents that run side by side, each with a fresh context, and
 * gets back what each one found. The sub-agents themselves are run by the
 * agent loop (packages/core); this file only defines the call.
 */

const TITLE_MAX = 80;
const INSTRUCTIONS_MAX = 4_000;
/** Tasks in one call; the admin's agent.subagents.maxTasks may be lower. */
export const DELEGATE_MAX_TASKS = 16;

export interface DelegateTask {
  title: string;
  instructions: string;
  /** Works in a copy of the workspace and may change files there (ADR 0026). */
  write?: boolean;
}

export interface DelegateResult {
  title: string;
  /** completed, cancelled, timeout, max_iterations, stuck or error. */
  status: string;
  /** The sub-agent's final answer (or what it had when it stopped). */
  summary: string;
  iterations: number;
  /** A writing task's changes, to bring in with apply_changes (ADR 0026). */
  changeSet?: string;
  changes?: { path: string; kind: string; added: number; removed: number }[];
}

/** Runs the sub-agents; provided by the agent loop. */
export interface DelegatePort {
  /** Most tasks one call may give. */
  maxTasks: number;
  run(
    tasks: readonly DelegateTask[],
    ctx: { signal: AbortSignal; opId: string; callId: string },
  ): Promise<DelegateResult[]>;
}

/** Validates the model's arguments into tasks. */
export function parseDelegateTasks(raw: unknown, maxTasks: number): DelegateTask[] {
  const tasks = asArgs(raw)['tasks'];
  if (!Array.isArray(tasks) || tasks.length === 0) {
    throw argsError('tasks 인자는 하나 이상의 작업 배열이어야 합니다.');
  }
  if (tasks.length > maxTasks) {
    throw argsError(`한 번에 맡길 수 있는 작업은 ${maxTasks}개까지입니다. 나눠서 맡기세요.`);
  }
  return tasks.map((t, i) => {
    const item = asArgs(t);
    const title = typeof item['title'] === 'string' ? item['title'].trim() : '';
    const instructions =
      typeof item['instructions'] === 'string' ? item['instructions'].trim() : '';
    if (title === '' || instructions === '') {
      throw argsError(`tasks[${i}]에 title과 instructions가 필요합니다.`);
    }
    if (title.length > TITLE_MAX) throw argsError(`title은 ${TITLE_MAX}자 이하여야 합니다.`);
    if (instructions.length > INSTRUCTIONS_MAX) {
      throw argsError(`instructions는 ${INSTRUCTIONS_MAX}자 이하여야 합니다.`);
    }
    return item['write'] === true ? { title, instructions, write: true } : { title, instructions };
  });
}

export const delegateTasksTool: Tool = {
  spec: {
    name: 'delegate_tasks',
    description: [
      '서로 독립적인 조사·분석 작업을 하위 에이전트들에게 동시에 맡기고 각각의 결과를 받습니다.',
      '여러 모듈·파일·주제를 따로 살펴봐야 할 때 쓰면 빠르고 문맥을 아낄 수 있습니다.',
      '하위 에이전트는 기본으로 읽기·검색(켜져 있으면 웹 검색)만 합니다. write: true인 작업은 작업 폴더의 복사본에서 파일을 고치고, 그 변경(changeSet)은 apply_changes로 승인을 받아 작업 폴더에 적용합니다. 명령 실행·커밋은 하지 않습니다.',
      '하위 에이전트는 이 대화를 모르므로, 지시(instructions)는 그것만 읽고 일할 수 있게 완결되게 쓰세요(무엇을, 어디서, 무엇을 돌려줄지).',
      '작업끼리 결과를 주고받아야 하거나 작은 일 하나라면 맡기지 말고 직접 하세요.',
    ].join(' '),
    parameters: {
      type: 'object',
      properties: {
        tasks: {
          type: 'array',
          description:
            '서로 독립적인 하위 작업 목록. 작업마다 하위 에이전트 하나가 이 대화를 모른 채 새로 시작하므로, instructions만 읽고 할 수 있게 완결되게 쓰세요',
          minItems: 1,
          maxItems: DELEGATE_MAX_TASKS,
          items: {
            type: 'object',
            properties: {
              title: { type: 'string', description: `짧은 작업 이름(${TITLE_MAX}자 이하)` },
              instructions: {
                type: 'string',
                description: '하위 에이전트에게 줄 완결된 지시: 할 일, 볼 곳, 돌려줄 결과',
              },
              write: {
                type: 'boolean',
                description:
                  '파일을 고치는 작업이면 true: 작업 폴더의 복사본에서 고치고, 결과의 changeSet을 apply_changes로 확인·적용합니다',
              },
            },
            required: ['title', 'instructions'],
            additionalProperties: false,
          },
        },
      },
      required: ['tasks'],
      additionalProperties: false,
    },
  },
  trust: 'builtin',
  category: 'read',
  capabilities: ['agent.delegate'],
  summarize: (raw) => {
    const tasks = asArgs(raw)['tasks'];
    if (!Array.isArray(tasks)) return '';
    const titles = tasks
      .map((t) => asArgs(t)['title'])
      .filter((t): t is string => typeof t === 'string');
    return `${titles.length}개: ${titles.join(', ')}`;
  },
  summarizeResult: (output) => {
    try {
      const parsed = JSON.parse(output) as { results?: { status?: string }[] };
      const results = parsed.results ?? [];
      const done = results.filter((r) => r.status === 'completed').length;
      return `하위 작업 ${results.length}개 중 ${done}개 완료`;
    } catch {
      return '하위 작업 결과';
    }
  },
  async execute(raw, ctx) {
    if (!ctx.delegate || ctx.callId === undefined) {
      throw new BlackbearError(
        ErrorCode.ToolFailed,
        '이 실행에서는 하위 에이전트를 쓸 수 없습니다.',
      );
    }
    const tasks = parseDelegateTasks(raw, ctx.delegate.maxTasks);
    const results = await ctx.delegate.run(tasks, {
      signal: ctx.signal,
      opId: ctx.opId,
      callId: ctx.callId,
    });
    return JSON.stringify({
      results,
      note: '하위 에이전트의 결과입니다. 사실을 확인해야 하면 직접 파일을 읽어 확인한 뒤 답하세요.',
    });
  },
};
