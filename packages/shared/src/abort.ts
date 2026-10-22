// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

export type AbortCause = 'cancelled' | 'timeout';

export interface DeadlineSignal {
  readonly signal: AbortSignal;
  /** Why the signal fired, or undefined while it is still live. */
  cause(): AbortCause | undefined;
  /** Restarts the timeout window (used for idle timeouts on streams). */
  touch(): void;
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

  const fire = (why: AbortCause): void => {
    if (fired) return;
    fired = why;
    controller.abort(why);
  };
  const arm = (): void => {
    if (timer) clearTimeout(timer);
    if (timeoutMs > 0 && !fired) timer = setTimeout(() => fire('timeout'), timeoutMs);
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
