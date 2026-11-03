// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import type { UserAnswer, UserQuestion, UserQuestionPort } from '@blackbear/tools';
import { sanitizeForScreen } from './diff-view.js';
import { charWidth, truncateToWidth } from './width.js';

export interface PendingQuestion {
  question: UserQuestion;
  reply(answer: UserAnswer): void;
}

type Listener = (pending: PendingQuestion | null) => void;

/**
 * ask_user port for the TUI (ADR 0019): the model's question waits here until
 * the App answers it from the choice list. Cancelling the turn closes it.
 */
export class PromptQuestions implements UserQuestionPort {
  private pending: PendingQuestion | null = null;
  private readonly listeners = new Set<Listener>();

  get current(): PendingQuestion | null {
    return this.pending;
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    listener(this.pending);
    return () => {
      this.listeners.delete(listener);
    };
  }

  ask(question: UserQuestion, signal: AbortSignal): Promise<UserAnswer> {
    if (signal.aborted) return Promise.resolve({ kind: 'dismissed' });
    return new Promise((resolve) => {
      const settle = (answer: UserAnswer): void => {
        if (this.pending !== entry) return;
        signal.removeEventListener('abort', onAbort);
        this.set(null);
        resolve(answer);
      };
      const onAbort = (): void => settle({ kind: 'dismissed' });
      const entry: PendingQuestion = { question, reply: settle };
      signal.addEventListener('abort', onAbort, { once: true });
      // One question at a time: the agent runs tool calls one after another.
      this.pending?.reply({ kind: 'dismissed' });
      this.set(entry);
    });
  }

  private set(pending: PendingQuestion | null): void {
    this.pending = pending;
    for (const listener of this.listeners) listener(pending);
  }
}

export interface QuestionChoice {
  key: string;
  label: string;
  /** null = "type an answer of my own". */
  answer: UserAnswer | null;
}

/** The model's options, then "직접 입력" and "답하지 않기". */
export function questionChoices(question: UserQuestion): QuestionChoice[] {
  const choices: QuestionChoice[] = question.options.map((text, index) => ({
    key: String(index + 1),
    label: text,
    answer: { kind: 'choice', index, text },
  }));
  choices.push({ key: String(choices.length + 1), label: '직접 입력…', answer: null });
  choices.push({ key: '0', label: '답하지 않기 (Esc)', answer: { kind: 'dismissed' } });
  return choices;
}

/** Most rows the question text takes; the rest of a long question is cut with "…". */
export const QUESTION_MAX_ROWS = 6;

/** Wraps `text` into rows of at most `width` columns (wide characters count 2). */
export function wrapToWidth(text: string, width: number): string[] {
  const rows: string[] = [];
  for (const paragraph of text.split('\n')) {
    let row = '';
    let used = 0;
    for (const ch of paragraph) {
      const w = charWidth(ch);
      if (used + w > width && row !== '') {
        rows.push(row);
        row = '';
        used = 0;
      }
      row += ch;
      used += w;
    }
    rows.push(row);
  }
  return rows;
}

export interface QuestionLayout {
  /** Question text rows under the heading. */
  body: string[];
  /** Rows of the whole dialog. */
  total: number;
  /** Row of the first choice, counted from the heading. */
  choicesTop: number;
}

/** How the question fits: heading, wrapped question (capped), one row per choice. */
export function questionLayout(question: UserQuestion, columns: number): QuestionLayout {
  const width = Math.max(10, columns - 3);
  let body = wrapToWidth(sanitizeForScreen(question.question), width);
  if (body.length > QUESTION_MAX_ROWS) {
    body = body.slice(0, QUESTION_MAX_ROWS);
    body[QUESTION_MAX_ROWS - 1] = truncateToWidth(`${body[QUESTION_MAX_ROWS - 1] ?? ''}…`, width);
  }
  const choicesTop = 1 + body.length;
  return { body, total: choicesTop + questionChoices(question).length, choicesTop };
}
