// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

/**
 * Line diff for approval previews and the transcript. Common leading and
 * trailing lines are skipped first; the differing middle gets an LCS diff
 * when it is small enough, otherwise it is shown as removed-then-added.
 */

export interface LineDiff {
  /** Unified-diff style rows: "@@ -a,b +c,d @@", " context", "-removed", "+added". */
  lines: string[];
  added: number;
  removed: number;
}

type Op = { kind: ' ' | '-' | '+'; text: string };

/** Above this many LCS cells the middle is shown as a block replacement. */
const LCS_MAX_CELLS = 2_000_000;
const DEFAULT_CONTEXT = 3;
/** Rows kept in a preview; the rest is summarized in one row. */
export const DIFF_MAX_LINES = 400;

export function splitLines(text: string): string[] {
  if (text === '') return [];
  const lines = text.split('\n');
  if (lines.at(-1) === '') lines.pop();
  return lines;
}

function middleOps(a: readonly string[], b: readonly string[]): Op[] {
  const n = a.length;
  const m = b.length;
  if (n * m > LCS_MAX_CELLS) {
    return [
      ...a.map((text) => ({ kind: '-' as const, text })),
      ...b.map((text) => ({ kind: '+' as const, text })),
    ];
  }
  // lcs[i * (m + 1) + j] = LCS length of a[i..] and b[j..].
  const width = m + 1;
  const lcs = new Uint32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i * width + j] =
        a[i] === b[j]
          ? (lcs[(i + 1) * width + j + 1] ?? 0) + 1
          : Math.max(lcs[(i + 1) * width + j] ?? 0, lcs[i * width + j + 1] ?? 0);
    }
  }
  const ops: Op[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      ops.push({ kind: ' ', text: a[i] as string });
      i++;
      j++;
    } else if ((lcs[(i + 1) * width + j] ?? 0) >= (lcs[i * width + j + 1] ?? 0)) {
      ops.push({ kind: '-', text: a[i++] as string });
    } else {
      ops.push({ kind: '+', text: b[j++] as string });
    }
  }
  while (i < n) ops.push({ kind: '-', text: a[i++] as string });
  while (j < m) ops.push({ kind: '+', text: b[j++] as string });
  return ops;
}

function diffOps(a: readonly string[], b: readonly string[]): Op[] {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  return [
    ...a.slice(0, start).map((text) => ({ kind: ' ' as const, text })),
    ...middleOps(a.slice(start, endA), b.slice(start, endB)),
    ...a.slice(endA).map((text) => ({ kind: ' ' as const, text })),
  ];
}

/** Diff of two texts with "\n" line breaks, grouped into hunks with `context` lines around changes. */
export function lineDiff(before: string, after: string, context = DEFAULT_CONTEXT): LineDiff {
  const ops = diffOps(splitLines(before), splitLines(after));
  const changes: number[] = [];
  ops.forEach((op, i) => {
    if (op.kind !== ' ') changes.push(i);
  });
  const added = ops.filter((op) => op.kind === '+').length;
  const removed = ops.filter((op) => op.kind === '-').length;

  // Line numbers before each op, for hunk headers.
  const oldNo: number[] = [];
  const newNo: number[] = [];
  let o = 0;
  let n = 0;
  for (const op of ops) {
    oldNo.push(o);
    newNo.push(n);
    if (op.kind !== '+') o++;
    if (op.kind !== '-') n++;
  }

  const lines: string[] = [];
  let k = 0;
  while (k < changes.length) {
    const first = changes[k] as number;
    let last = first;
    while (k + 1 < changes.length && (changes[k + 1] as number) - last <= 2 * context + 1) {
      last = changes[++k] as number;
    }
    k++;
    const from = Math.max(0, first - context);
    const to = Math.min(ops.length, last + context + 1);
    const slice = ops.slice(from, to);
    const oldCount = slice.filter((op) => op.kind !== '+').length;
    const newCount = slice.filter((op) => op.kind !== '-').length;
    const oldStart = (oldNo[from] ?? 0) + (oldCount > 0 ? 1 : 0);
    const newStart = (newNo[from] ?? 0) + (newCount > 0 ? 1 : 0);
    lines.push(`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`);
    for (const op of slice) lines.push(`${op.kind}${op.text}`);
  }
  return { lines, added, removed };
}

/** Caps a diff for display, saying how many rows were left out. */
export function capDiffLines(lines: readonly string[], max = DIFF_MAX_LINES): string[] {
  if (lines.length <= max) return [...lines];
  return [...lines.slice(0, max), `…(${lines.length - max}줄 더)`];
}
