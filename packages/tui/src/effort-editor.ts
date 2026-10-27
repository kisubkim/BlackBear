// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { EFFORT_LEVELS } from '@blackbear/providers';
import type { EffortLevel } from '@blackbear/providers';
import type { EffortView } from './builtin-commands.js';
import { EFFORT_TEXT } from './builtin-commands.js';
import { padToWidth, truncateToWidth } from './width.js';

/**
 * `/effort edit`: a checklist of the levels the model in use takes, opened
 * above the input. Space toggles, Enter saves to the connection, Delete goes
 * back to the preset (or the common levels), Esc closes without saving.
 */
export interface EffortEditorState {
  view: EffortView;
  levels: ReadonlySet<EffortLevel>;
  numbers: boolean;
  /** 0..EFFORT_LEVELS.length-1 = a level, EFFORT_LEVELS.length = numbers. */
  selected: number;
}

export const EFFORT_EDITOR_ITEMS = EFFORT_LEVELS.length + 1;

const SOURCE_TEXT: Record<EffortView['source'], string> = {
  connection: '연결 설정에 저장된 값',
  preset: '알려진 모델 기본값',
  default: '일반 기본값',
};

export function openEffortEditor(view: EffortView): EffortEditorState {
  return { view, levels: new Set(view.spec.levels), numbers: view.spec.numbers, selected: 0 };
}

export function moveEffortEditor(state: EffortEditorState, delta: number): EffortEditorState {
  const n = EFFORT_EDITOR_ITEMS;
  return { ...state, selected: (state.selected + delta + n) % n };
}

export function toggleEffortEditor(state: EffortEditorState): EffortEditorState {
  if (state.selected === EFFORT_LEVELS.length) return { ...state, numbers: !state.numbers };
  const level = EFFORT_LEVELS[state.selected];
  if (!level) return state;
  const levels = new Set(state.levels);
  if (levels.has(level)) levels.delete(level);
  else levels.add(level);
  return { ...state, levels };
}

/** The checked levels in the usual order (none … max). */
export function editedLevels(state: EffortEditorState): EffortLevel[] {
  return EFFORT_LEVELS.filter((l) => state.levels.has(l));
}

export type EffortEditorTone = 'title' | 'item' | 'selected' | 'note';

export function effortEditorRows(
  state: EffortEditorState,
  columns: number,
): { text: string; tone: EffortEditorTone }[] {
  const width = Math.max(1, columns - 1);
  const rows: { text: string; tone: EffortEditorTone }[] = [
    {
      text: truncateToWidth(
        `추론 수준 목록 · ${state.view.model} · 지금: ${SOURCE_TEXT[state.view.source]}`,
        width,
      ),
      tone: 'title',
    },
  ];
  const item = (index: number, checked: boolean, name: string, text: string): void => {
    const selected = index === state.selected;
    rows.push({
      text: truncateToWidth(
        `${selected ? '›' : ' '} [${checked ? 'x' : ' '}] ${padToWidth(name, 8)} ${text}`,
        width,
      ),
      tone: selected ? 'selected' : 'item',
    });
  };
  EFFORT_LEVELS.forEach((level, i) => item(i, state.levels.has(level), level, EFFORT_TEXT[level]));
  item(EFFORT_LEVELS.length, state.numbers, '1~100', '숫자로 지정 (DeepSeek V4.1 등)');
  if (state.view.spec.note) {
    rows.push({ text: truncateToWidth(`  참고: ${state.view.spec.note}`, width), tone: 'note' });
  }
  if (state.view.connection === null) {
    rows.push({
      text: truncateToWidth(
        '  저장된 연결이 아니라 저장할 수 없습니다 (/server add 로 연결을 저장하세요)',
        width,
      ),
      tone: 'note',
    });
  }
  return rows;
}
