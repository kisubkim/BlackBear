// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { BlackbearError, ErrorCode } from '@blackbear/shared';
import { asArgs, stringArg } from './fs-tools.js';
import type { Tool } from './tools.js';
import { argsError } from './workspace.js';

/**
 * ask_user (ADR 0019): the model asks the person a question with choices and
 * waits for the answer, instead of ending its reply with a question in prose.
 * It has no effect outside the conversation. Questions and answers are
 * conversation content: shown on screen and sent to the model, never logged.
 */

export const ASK_USER_MAX_OPTIONS = 6;
const QUESTION_MAX_CHARS = 500;
const OPTION_MAX_CHARS = 120;

export interface UserQuestion {
  question: string;
  /** 2..ASK_USER_MAX_OPTIONS choices; the person may also type an answer of their own. */
  options: readonly string[];
}

export type UserAnswer =
  | { kind: 'choice'; index: number; text: string }
  | { kind: 'text'; text: string }
  /** Closed without answering (Esc). */
  | { kind: 'dismissed' };

/** Where questions go: the TUI shows them as a choice list. */
export interface UserQuestionPort {
  /** Resolves with `dismissed` when the signal aborts. */
  ask(question: UserQuestion, signal: AbortSignal): Promise<UserAnswer>;
}

/** Validates the model's arguments into a question. */
export function parseUserQuestion(raw: unknown): UserQuestion {
  const args = asArgs(raw);
  const question = stringArg(args, 'question', true).trim();
  if (question === '') throw argsError('question 인자가 비어 있습니다.');
  if (question.length > QUESTION_MAX_CHARS) {
    throw argsError(`question은 ${QUESTION_MAX_CHARS}자 이하여야 합니다.`);
  }
  const options = args['options'];
  if (!Array.isArray(options)) throw argsError('options 인자는 문자열 배열이어야 합니다.');
  const clean = options.map((o) => (typeof o === 'string' ? o.trim() : ''));
  if (clean.some((o) => o === ''))
    throw argsError('options의 항목은 비어 있지 않은 문자열이어야 합니다.');
  if (clean.length < 2 || clean.length > ASK_USER_MAX_OPTIONS) {
    throw argsError(`options는 2~${ASK_USER_MAX_OPTIONS}개여야 합니다.`);
  }
  if (clean.some((o) => o.length > OPTION_MAX_CHARS)) {
    throw argsError(`options의 항목은 ${OPTION_MAX_CHARS}자 이하여야 합니다.`);
  }
  if (new Set(clean).size !== clean.length) throw argsError('options에 같은 항목이 있습니다.');
  return { question, options: clean };
}

/** What the model receives as the tool result. */
export function answerText(answer: UserAnswer): string {
  switch (answer.kind) {
    case 'choice':
      return JSON.stringify({ answer: answer.text, choice: answer.index + 1 });
    case 'text':
      return JSON.stringify({ answer: answer.text, choice: null });
    case 'dismissed':
      return '사용자가 답하지 않고 질문을 닫았습니다. 답을 추측해서 진행하지 말고, 지금까지 한 일을 정리한 뒤 응답을 마치세요.';
  }
}

export const askUserTool: Tool = {
  spec: {
    name: 'ask_user',
    description:
      '사용자에게 선택지가 있는 질문을 하고 답을 기다립니다. 진행 방향을 사용자가 정해야 할 때 응답 본문에 질문을 쓰는 대신 이 도구를 쓰세요. 사용자는 선택지 중 하나를 고르거나 직접 답을 입력할 수 있습니다.',
    parameters: {
      type: 'object',
      properties: {
        question: { type: 'string', description: '사용자에게 할 질문(한 문장)' },
        options: {
          type: 'array',
          items: { type: 'string' },
          minItems: 2,
          maxItems: ASK_USER_MAX_OPTIONS,
          description: `고를 수 있는 답(2~${ASK_USER_MAX_OPTIONS}개, 각각 짧게)`,
        },
      },
      required: ['question', 'options'],
      additionalProperties: false,
    },
  },
  trust: 'builtin',
  category: 'read',
  capabilities: ['user.ask'],
  summarize: (raw) => {
    const question = asArgs(raw)['question'];
    return typeof question === 'string' ? question : '';
  },
  summarizeResult: (output) => {
    try {
      const parsed = JSON.parse(output) as { answer?: unknown };
      if (typeof parsed.answer === 'string') return `답: ${parsed.answer}`;
    } catch {
      // Not JSON: the person closed the question.
    }
    return '답하지 않음';
  },
  async execute(raw, ctx) {
    const question = parseUserQuestion(raw);
    if (!ctx.questions) {
      throw new BlackbearError(ErrorCode.ToolFailed, '이 실행에서는 사용자에게 물을 수 없습니다.');
    }
    return answerText(await ctx.questions.ask(question, ctx.signal));
  },
};
