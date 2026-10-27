// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

/**
 * Reasoning effort (`/effort`). Servers and models differ: some take named
 * levels, some a number, some only "none" (thinking off), some nothing. The
 * levels a model takes come from the connection settings, else from the
 * presets below (by model name), else DEFAULT_EFFORTS.
 */

/** Every named level any server is known to take, in increasing effort. */
export const EFFORT_LEVELS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
export type EffortLevel = (typeof EFFORT_LEVELS)[number];
export const MIN_EFFORT_NUMBER = 1;
export const MAX_EFFORT_NUMBER = 100;

/** A named level, or a number 1-100 for models with a continuous dial (e.g. DeepSeek V4.1). */
export type ReasoningEffort = EffortLevel | number;

export interface EffortSpec {
  /** Levels the model takes (empty = it has no reasoning effort). */
  levels: EffortLevel[];
  /** Whether a number 1-100 may be given. */
  numbers: boolean;
  /** What the levels mean for this model (shown by /effort). */
  note?: string;
}

/** For models with no setting or preset: the common OpenAI-style levels. */
export const DEFAULT_EFFORTS: EffortSpec = {
  levels: ['low', 'medium', 'high'],
  numbers: false,
};

interface Preset {
  match: RegExp;
  spec: EffortSpec;
}

/**
 * Known models, matched on the model id. Checked against the servers' own
 * documentation and tests (2026-10-28); a connection setting overrides them.
 */
const PRESETS: readonly Preset[] = [
  {
    match: /deepseek[-_]?v4\.1/i,
    spec: {
      levels: ['none', 'low', 'high', 'xhigh', 'max'],
      numbers: true,
      note: 'vLLM 기준 low=25 · high=50 · xhigh=75 · max=100 (DeepSeek API는 low=50 · high=75), 숫자 1~100, none은 생각 끔. medium·minimal은 거부됨',
    },
  },
  {
    match: /gemma[-_ ]?4/i,
    spec: {
      levels: ['none', 'low', 'medium', 'high'],
      numbers: false,
      note: 'Ollama에서 none은 생각을 끄고, 나머지는 켜기만 합니다(수준에 따른 차이 거의 없음). 숫자는 거부됨',
    },
  },
  {
    match: /gpt-oss/i,
    spec: { levels: ['low', 'medium', 'high'], numbers: false },
  },
];

/** The built-in levels for a model id, or null when there is no preset. */
export function presetEfforts(model: string): EffortSpec | null {
  return PRESETS.find((p) => p.match.test(model))?.spec ?? null;
}

/** Parses what the user typed: a level name, or a whole number 1-100. */
export function parseEffort(text: string): ReasoningEffort | null {
  const value = text.trim().toLowerCase();
  const level = EFFORT_LEVELS.find((l) => l === value);
  if (level) return level;
  if (/^\d{1,3}$/.test(value)) {
    const n = Number(value);
    if (n >= MIN_EFFORT_NUMBER && n <= MAX_EFFORT_NUMBER) return n;
  }
  return null;
}

/** Whether `effort` is one the spec allows. */
export function effortAllowed(effort: ReasoningEffort, spec: EffortSpec): boolean {
  return typeof effort === 'number' ? spec.numbers : spec.levels.includes(effort);
}
