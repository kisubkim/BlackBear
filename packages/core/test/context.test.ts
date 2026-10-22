// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { describe, expect, it } from 'vitest';
import {
  ContextManager,
  Conversation,
  MESSAGE_OVERHEAD_TOKENS,
  TokenEstimator,
  estimateTextTokens,
} from '@blackbear/core';

function conversation(turns: number, chars = 400): Conversation {
  const c = new Conversation('system prompt');
  for (let i = 0; i < turns; i++) {
    c.append({ role: 'user', content: `q${i} ${'x'.repeat(chars)}` });
    c.append({ role: 'assistant', content: `a${i} ${'y'.repeat(chars)}` });
  }
  return c;
}

describe('token estimate', () => {
  it('counts Hangul as about one token per character and code at ~3.5 chars per token', () => {
    expect(estimateTextTokens('안녕하세요')).toBe(5);
    expect(estimateTextTokens('const x = 1;')).toBe(Math.ceil(12 / 3.5));
    expect(estimateTextTokens('')).toBe(0);
  });

  it('calibrates toward the server-reported prompt size, smoothed and clamped', () => {
    const e = new TokenEstimator();
    e.calibrate(100, 200);
    expect(e.ratio).toBeCloseTo(1.5);
    e.calibrate(100, 200);
    expect(e.ratio).toBeCloseTo(1.75);
    const wild = new TokenEstimator();
    wild.calibrate(100, 100_000); // bogus usage report
    expect(wild.ratio).toBeLessThanOrEqual(2);
    wild.calibrate(0, 50);
    wild.calibrate(50, -1);
    expect(wild.ratio).toBeLessThanOrEqual(2);
  });
});

describe('ContextManager', () => {
  it('keeps everything when it fits', () => {
    const cm = new ContextManager({ maxChars: 100_000, contextTokens: 32_000 });
    const build = cm.build(conversation(3));
    expect(build.droppedMessages).toBe(0);
    expect(build.messages).toHaveLength(7);
    expect(build.unit).toBe('tokens');
  });

  it('drops the oldest exchanges to fit the token budget, keeping the system prompt', () => {
    // Each message ~ 4 + 400/3.5 ≈ 119 tokens; window 1024 - reserve 256 = 768.
    const cm = new ContextManager({ maxChars: 100_000, contextTokens: 1024 });
    const build = cm.build(conversation(10));
    expect(build.droppedMessages).toBeGreaterThan(0);
    expect(build.droppedMessages % 2).toBe(0); // whole exchanges only
    expect(build.messages[0]).toEqual({ role: 'system', content: 'system prompt' });
    expect(build.messages.at(-1)?.content.startsWith('a9')).toBe(true);
    expect(build.estimatedTokens).toBeLessThanOrEqual(build.budget);
  });

  it('accounts for tool definitions and the output reserve', () => {
    const cm = new ContextManager({
      maxChars: 100_000,
      contextTokens: 2048,
      reserveOutputTokens: 1024,
    });
    const without = cm.build(conversation(10)).droppedMessages;
    const withTools = cm.build(conversation(10), 400).droppedMessages;
    expect(withTools).toBeGreaterThan(without);
  });

  it('trims more after learning that the server counts more tokens', () => {
    const cm = new ContextManager({ maxChars: 100_000, contextTokens: 4096 });
    const first = cm.build(conversation(12));
    cm.observe(first, first.rawTokens * 3);
    cm.observe(first, first.rawTokens * 3);
    expect(cm.build(conversation(12)).droppedMessages).toBeGreaterThan(first.droppedMessages);
  });

  it('falls back to the character budget without a known context window', () => {
    const cm = new ContextManager({ maxChars: 1_000 });
    const build = cm.build(conversation(10));
    expect(build.unit).toBe('chars');
    expect(build.droppedMessages).toBeGreaterThan(0);
  });

  it('always keeps the latest exchange', () => {
    const cm = new ContextManager({ maxChars: 100_000, contextTokens: 512 });
    const c = new Conversation();
    c.append({ role: 'user', content: 'z'.repeat(10_000) });
    expect(cm.build(c).messages).toHaveLength(1);
    expect(MESSAGE_OVERHEAD_TOKENS).toBeGreaterThan(0);
  });
});
