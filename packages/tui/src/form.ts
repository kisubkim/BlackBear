// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import type { Key } from './keys.js';
import { padToWidth, textWidth, truncateToWidth } from './width.js';

/**
 * A dialog in the middle of the screen for commands that take several values
 * (`/server add`, `/config`, `/sandbox`), in place of one long command line.
 * Pure state and layout; App draws the rows and routes keys here.
 *
 * Keys: ↑↓ or Tab/Shift+Tab move between fields, typing edits a text field,
 * ←→ move in the text or change a choice, Space flips a switch, Enter on a
 * field moves on (on the last one, or with Ctrl+S, it submits), Esc closes.
 */

export interface FormChoice {
  value: string;
  label: string;
}

export interface FormField {
  key: string;
  label: string;
  /** text: free text; choice: one of `choices` (←→); toggle: on/off (Space). */
  kind: 'text' | 'choice' | 'toggle';
  /** Starting value; for toggles "on" or "off". */
  value: string;
  choices?: readonly FormChoice[];
  placeholder?: string;
  /** One line under the field (current value, admin limit, example). */
  help?: string;
  required?: boolean;
  /** Message when the value is not acceptable, null when it is. */
  validate?: (value: string) => string | null;
}

export interface FormSpec {
  title: string;
  /** Lines under the title. */
  intro?: readonly string[];
  fields: readonly FormField[];
  submitLabel: string;
  /**
   * Called with every value (and the keys that changed). Resolves with lines
   * to show in the conversation, or throws with a message shown in the form.
   */
  submit: (values: Record<string, string>, changed: readonly string[]) => Promise<string[]>;
  /** Shown while `submit` runs (e.g. "서버 확인 중…"). */
  busyText?: string;
}

export interface FormState {
  spec: FormSpec;
  values: string[];
  /** Caret position (characters) in each text field. */
  carets: number[];
  /** Index of the focused field; `fields.length` is the submit button. */
  focus: number;
  error: string | null;
  busy: boolean;
}

export type FormAction =
  | { type: 'update'; state: FormState }
  | { type: 'submit'; state: FormState }
  | { type: 'cancel' }
  | { type: 'none' };

export function openForm(spec: FormSpec): FormState {
  return {
    spec,
    values: spec.fields.map((f) => f.value),
    carets: spec.fields.map((f) => [...f.value].length),
    focus: 0,
    error: null,
    busy: false,
  };
}

/** Values by key. */
export function formValues(state: FormState): Record<string, string> {
  const out: Record<string, string> = {};
  state.spec.fields.forEach((f, i) => (out[f.key] = (state.values[i] ?? '').trim()));
  return out;
}

/** Keys whose value differs from where the form started. */
export function changedKeys(state: FormState): string[] {
  return state.spec.fields
    .filter((f, i) => (state.values[i] ?? '').trim() !== f.value.trim())
    .map((f) => f.key);
}

/** The first problem with the values, or null when they can be submitted. */
export function formProblem(state: FormState): { index: number; message: string } | null {
  for (const [i, f] of state.spec.fields.entries()) {
    const value = (state.values[i] ?? '').trim();
    if (f.required && value === '') return { index: i, message: `${f.label}을(를) 입력하세요.` };
    const message = value === '' && !f.required ? null : (f.validate?.(value) ?? null);
    if (message) return { index: i, message };
  }
  return null;
}

function withValue(state: FormState, index: number, value: string, caret: number): FormState {
  const values = [...state.values];
  const carets = [...state.carets];
  values[index] = value;
  carets[index] = caret;
  return { ...state, values, carets, error: null };
}

function cycle(field: FormField, value: string, step: number): string {
  if (field.kind === 'toggle') return value === 'on' ? 'off' : 'on';
  const choices = field.choices ?? [];
  if (choices.length === 0) return value;
  const at = Math.max(
    0,
    choices.findIndex((c) => c.value === value),
  );
  return choices[(at + step + choices.length) % choices.length]?.value ?? value;
}

/** What a key does to the form. */
export function formKey(state: FormState, key: Key): FormAction {
  if (state.busy) {
    return key.type === 'escape' || (key.type === 'ctrl' && key.key === 'c')
      ? { type: 'cancel' }
      : { type: 'none' };
  }
  const fields = state.spec.fields;
  const last = fields.length; // the submit button
  const move = (step: number): FormAction => ({
    type: 'update',
    state: { ...state, focus: (state.focus + step + last + 1) % (last + 1) },
  });
  const field = fields[state.focus];
  const value = state.values[state.focus] ?? '';
  const caret = state.carets[state.focus] ?? 0;
  const chars = [...value];
  const submit = (): FormAction => {
    const problem = formProblem(state);
    if (problem) {
      return {
        type: 'update',
        state: { ...state, focus: problem.index, error: problem.message },
      };
    }
    return { type: 'submit', state: { ...state, busy: true, error: null } };
  };

  switch (key.type) {
    case 'escape':
      return { type: 'cancel' };
    case 'ctrl':
      if (key.key === 'c') return { type: 'cancel' };
      if (key.key === 's') return submit();
      if (field?.kind === 'text' && key.key === 'u')
        return update(withValue(state, state.focus, chars.slice(caret).join(''), 0));
      if (field?.kind === 'text' && key.key === 'a')
        return update({ ...state, carets: setAt(state.carets, state.focus, 0) });
      if (field?.kind === 'text' && key.key === 'e')
        return update({ ...state, carets: setAt(state.carets, state.focus, chars.length) });
      return { type: 'none' };
    case 'tab':
      return move(1);
    case 'shift-tab':
      return move(-1);
    case 'enter':
      if (state.focus >= last) return submit();
      if (state.focus === last - 1) return submit();
      return move(1);
    case 'move':
      if (key.to === 'up') return move(-1);
      if (key.to === 'down') return move(1);
      if (!field) return { type: 'none' };
      if (field.kind !== 'text') {
        if (key.to === 'left' || key.to === 'right') {
          const next = cycle(field, value, key.to === 'left' ? -1 : 1);
          return update(withValue(state, state.focus, next, 0));
        }
        return { type: 'none' };
      }
      if (key.to === 'left')
        return update({
          ...state,
          carets: setAt(state.carets, state.focus, Math.max(0, caret - 1)),
        });
      if (key.to === 'right')
        return update({
          ...state,
          carets: setAt(state.carets, state.focus, Math.min(chars.length, caret + 1)),
        });
      if (key.to === 'home')
        return update({ ...state, carets: setAt(state.carets, state.focus, 0) });
      if (key.to === 'end')
        return update({ ...state, carets: setAt(state.carets, state.focus, chars.length) });
      return { type: 'none' };
    case 'text':
    case 'paste': {
      if (!field) return { type: 'none' };
      if (field.kind !== 'text') {
        return key.text === ' '
          ? update(withValue(state, state.focus, cycle(field, value, 1), 0))
          : { type: 'none' };
      }
      // One line per field: line breaks in pasted text become nothing.
      const typed = [...key.text.replace(/[\r\n\t]+/g, '')];
      const next = [...chars.slice(0, caret), ...typed, ...chars.slice(caret)];
      return update(withValue(state, state.focus, next.join(''), caret + typed.length));
    }
    case 'backspace':
      if (field?.kind !== 'text' || caret === 0) return { type: 'none' };
      return update(
        withValue(
          state,
          state.focus,
          [...chars.slice(0, caret - 1), ...chars.slice(caret)].join(''),
          caret - 1,
        ),
      );
    case 'delete':
      if (field?.kind !== 'text' || caret >= chars.length) return { type: 'none' };
      return update(
        withValue(
          state,
          state.focus,
          [...chars.slice(0, caret), ...chars.slice(caret + 1)].join(''),
          caret,
        ),
      );
    case 'delete-word': {
      if (field?.kind !== 'text' || caret === 0) return { type: 'none' };
      let start = caret;
      while (start > 0 && chars[start - 1] === ' ') start--;
      while (start > 0 && chars[start - 1] !== ' ') start--;
      return update(
        withValue(
          state,
          state.focus,
          [...chars.slice(0, start), ...chars.slice(caret)].join(''),
          start,
        ),
      );
    }
    default:
      return { type: 'none' };
  }
}

function update(state: FormState): FormAction {
  return { type: 'update', state };
}

function setAt(list: readonly number[], index: number, value: number): number[] {
  const copy = [...list];
  copy[index] = value;
  return copy;
}

export type FormTone =
  | 'blank'
  | 'border'
  | 'title'
  | 'intro'
  | 'label'
  | 'focused'
  | 'help'
  | 'error'
  | 'button'
  | 'button-focused'
  | 'busy';

export interface FormRow {
  /** Spaces before the box (centering). */
  indent: string;
  text: string;
  tone: FormTone;
}

export interface FormLayout {
  rows: FormRow[];
  /** Where the terminal cursor goes (the caret of the focused text field), or null. */
  cursor: { row: number; column: number } | null;
}

/** Labels get the room of the longest one, within these bounds. */
const LABEL_MIN = 10;
const LABEL_MAX = 24;

/**
 * Splits text into lines of at most `width` display columns, at spaces where
 * it can (a word longer than the line is cut).
 */
export function wrapWords(text: string, width: number): string[] {
  const room = Math.max(1, width);
  if (textWidth(text) <= room) return [text];
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(' ')) {
    const next = line === '' ? word : `${line} ${word}`;
    if (textWidth(next) <= room) {
      line = next;
      continue;
    }
    if (line !== '') lines.push(line);
    line = word;
    // A single word wider than the line goes in pieces of whole characters.
    while (textWidth(line) > room) {
      let cut = '';
      for (const ch of line) {
        if (cut !== '' && textWidth(cut + ch) > room) break;
        cut += ch;
      }
      lines.push(cut);
      line = line.slice(cut.length);
    }
  }
  if (line !== '') lines.push(line);
  return lines;
}

/**
 * The dialog as rows for an area of `columns` × `height`: a box in the
 * middle, one row per field plus its help line, then the error and the
 * submit button. Long values scroll horizontally so the caret stays visible.
 */
export function formLayout(state: FormState, columns: number, height: number): FormLayout {
  const boxWidth = Math.max(30, Math.min(columns - 2, 84));
  const inner = boxWidth - 4; // "│ " … " │"
  const indent = ' '.repeat(Math.max(0, Math.floor((columns - boxWidth) / 2)));
  const body: { text: string; tone: FormTone; caret?: number }[] = [];
  const spec = state.spec;
  body.push({ text: spec.title, tone: 'title' });
  for (const line of spec.intro ?? []) {
    for (const part of wrapWords(line, inner)) body.push({ text: part, tone: 'intro' });
  }
  body.push({ text: '', tone: 'intro' });

  // Room for the longest label (with " *"), so labels are not cut on wide screens.
  const LABEL_WIDTH = Math.max(
    LABEL_MIN,
    Math.min(
      LABEL_MAX,
      Math.floor(inner * 0.4),
      Math.max(...spec.fields.map((f) => textWidth(f.label + (f.required ? ' *' : '')))),
    ),
  );
  const fieldWidth = Math.max(8, inner - LABEL_WIDTH - 3);
  spec.fields.forEach((field, i) => {
    const focused = state.focus === i && !state.busy;
    const value = state.values[i] ?? '';
    let shown: string;
    let caretColumn: number | undefined;
    if (field.kind === 'text') {
      const chars = [...value];
      const caret = state.carets[i] ?? chars.length;
      if (value === '' && !focused) shown = field.placeholder ? `(${field.placeholder})` : '';
      else {
        // Scroll so the caret stays inside the field.
        let start = 0;
        while (textWidth(chars.slice(start, caret).join('')) > fieldWidth - 1) start++;
        shown = truncateToWidth(chars.slice(start).join(''), fieldWidth);
        caretColumn = textWidth(chars.slice(start, caret).join(''));
      }
    } else if (field.kind === 'toggle') {
      shown = value === 'on' ? '[x] 켜기' : '[ ] 끄기';
    } else {
      const choices = field.choices ?? [];
      const label = choices.find((c) => c.value === value)?.label ?? value;
      // Arrows only when ←→ can change something.
      shown = choices.length > 1 ? `◀ ${label} ▶` : `${label} (고를 수 있는 것이 이것뿐)`;
    }
    const marker = focused ? '›' : ' ';
    const prefix = `${marker} ${padToWidth(truncateToWidth(field.label + (field.required ? ' *' : ''), LABEL_WIDTH), LABEL_WIDTH)} `;
    body.push({
      text: `${prefix}${shown}`,
      tone: focused ? 'focused' : 'label',
      ...(focused && caretColumn !== undefined ? { caret: textWidth(prefix) + caretColumn } : {}),
    });
    if (field.help) {
      const pad = ' '.repeat(LABEL_WIDTH + 3);
      for (const part of wrapWords(field.help, inner - pad.length)) {
        body.push({ text: `${pad}${part}`, tone: 'help' });
      }
    }
  });

  body.push({ text: '', tone: 'intro' });
  // A refusal from the server or the policy can be long: shown whole.
  if (state.error) {
    for (const part of wrapWords(`! ${state.error}`, inner))
      body.push({ text: part, tone: 'error' });
  }
  if (state.busy) body.push({ text: spec.busyText ?? '처리 중…', tone: 'busy' });
  const buttonFocused = state.focus >= spec.fields.length && !state.busy;
  body.push({
    text: `${buttonFocused ? '›' : ' '} [ ${spec.submitLabel} ]   Esc 닫기`,
    tone: buttonFocused ? 'button-focused' : 'button',
  });

  // Box rows; help lines go first when the area is short.
  let content = body;
  const room = Math.max(3, height - 2);
  if (content.length > room)
    content = content.filter((r) => r.tone !== 'help' && r.tone !== 'intro');
  if (content.length > room) {
    // Keep the focused field in view.
    const focusRow = content.findIndex((r) => r.tone === 'focused' || r.tone === 'button-focused');
    const start = Math.max(0, Math.min(content.length - room, focusRow - Math.floor(room / 2)));
    content = content.slice(start, start + room);
  }
  const top = Math.max(0, Math.floor((height - content.length - 2) / 2));
  const rows: FormRow[] = [];
  for (let i = 0; i < top; i++) rows.push({ indent: '', text: '', tone: 'blank' });
  rows.push({ indent, text: `┌${'─'.repeat(boxWidth - 2)}┐`, tone: 'border' });
  let cursor: FormLayout['cursor'] = null;
  for (const line of content) {
    const text = truncateToWidth(line.text, inner);
    if (line.caret !== undefined) {
      cursor = { row: rows.length, column: textWidth(indent) + 2 + Math.min(line.caret, inner) };
    }
    rows.push({ indent, text: `│ ${padToWidth(text, inner)} │`, tone: line.tone });
  }
  rows.push({ indent, text: `└${'─'.repeat(boxWidth - 2)}┘`, tone: 'border' });
  while (rows.length < height) rows.push({ indent: '', text: '', tone: 'blank' });
  return { rows: rows.slice(0, height), cursor };
}
