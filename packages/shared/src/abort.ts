// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

export type AbortCause = 'cancelled' | 'timeout';

export interface DeadlineSignal {
  readonly signal: AbortSignal;
  /** Why the signal fired, or undefined while it is still live. */
  cause(): AbortCause | undefined;
  /** Restarts the timeout window (used for idle timeouts on streams). */
  touch(): void;
  /**
   * Stops the clock while a person is being asked something (approval,
   * question); `resume` goes on with the time that was left.
   */
  pause(): void;
  resume(): void;
  dispose(): void;
}

/**
 * Combines an optional parent signal (user cancellation) with a timeout and
 * remembers which one fired, so callers can report cancel vs. timeout.
 * `timeoutMs <= 0` disables the timeout.
 */
export function withDeadline(parent: AbortSignal | undefined, timeoutMs: number): DeadlineSignal {
  const controller = new AbortController();
  let fired: AbortCause | undefined;
  let timer: NodeJS.Timeout | undefined;
  // Time left in the window, and when the running timer was started.
  let left = timeoutMs;
  let startedAt = 0;
  let paused = 0;

  const fire = (why: AbortCause): void => {
    if (fired) return;
    fired = why;
    controller.abort(why);
  };
  const start = (ms: number): void => {
    if (timer) clearTimeout(timer);
    timer = undefined;
    left = ms;
    startedAt = Date.now();
    if (timeoutMs > 0 && !fired && paused === 0) timer = setTimeout(() => fire('timeout'), ms);
  };
  const arm = (): void => start(timeoutMs);
  // Nested pauses (a question inside an approval) count; the clock runs again at zero.
  const pause = (): void => {
    paused++;
    if (paused === 1 && timer) {
      clearTimeout(timer);
      timer = undefined;
      left = Math.max(0, left - (Date.now() - startedAt));
    }
  };
  const resume = (): void => {
    if (paused === 0) return;
    paused--;
    if (paused === 0) start(left);
  };
  // A parent created with AbortSignal.timeout() reports a timeout, not a cancel.
  const parentCause = (): AbortCause =>
    (parent?.reason as { name?: unknown } | undefined)?.name === 'TimeoutError'
      ? 'timeout'
      : 'cancelled';
  const onParentAbort = (): void => fire(parentCause());

  if (parent?.aborted) fire(parentCause());
  else parent?.addEventListener('abort', onParentAbort, { once: true });
  arm();

  return {
    signal: controller.signal,
    cause: () => fired,
    touch: arm,
    pause,
    resume,
    dispose: () => {
      if (timer) clearTimeout(timer);
      parent?.removeEventListener('abort', onParentAbort);
    },
  };
}

/** Resolves after `ms`, rejecting early if the signal aborts. */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('aborted'));
      return;
    }
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(new Error('aborted'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}
