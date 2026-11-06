// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { withDeadline } from '@blackbear/shared';

describe('withDeadline pause and resume', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('times out after the window when nothing pauses it', () => {
    const d = withDeadline(undefined, 1_000);
    vi.advanceTimersByTime(999);
    expect(d.signal.aborted).toBe(false);
    vi.advanceTimersByTime(1);
    expect(d.cause()).toBe('timeout');
  });

  it('stops the clock while paused and goes on with the time that was left', () => {
    const d = withDeadline(undefined, 1_000);
    vi.advanceTimersByTime(600);
    d.pause();
    vi.advanceTimersByTime(60_000); // a person reading a question for a minute
    expect(d.signal.aborted).toBe(false);
    d.resume();
    vi.advanceTimersByTime(399);
    expect(d.signal.aborted).toBe(false);
    vi.advanceTimersByTime(1);
    expect(d.cause()).toBe('timeout');
  });

  it('counts nested pauses and still reacts to a cancel while paused', () => {
    const parent = new AbortController();
    const d = withDeadline(parent.signal, 1_000);
    d.pause();
    d.pause();
    d.resume();
    vi.advanceTimersByTime(5_000);
    expect(d.signal.aborted).toBe(false);
    parent.abort();
    expect(d.cause()).toBe('cancelled');
    d.resume();
    d.dispose();
  });
});
