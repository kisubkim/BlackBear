// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { describe, expect, it, vi } from 'vitest';
import { Conversation, EventDispatcher } from '@blackbear/core';
import type { AgentEvent } from '@blackbear/core';

const start: AgentEvent = { type: 'turn_start', opId: 'op' };
const delta: AgentEvent = { type: 'assistant_delta', opId: 'op', delta: 'x' };

describe('EventDispatcher', () => {
  it('dispatches by type and to wildcard handlers, in order', () => {
    const d = new EventDispatcher();
    const seen: string[] = [];
    d.on('*', (e) => seen.push(`*:${e.type}`));
    d.on('assistant_delta', (e) => seen.push(`delta:${e.delta}`));
    d.emit(start);
    d.emit(delta);
    expect(seen).toEqual(['*:turn_start', 'delta:x', '*:assistant_delta']);
  });

  it('unsubscribes', () => {
    const d = new EventDispatcher();
    const handler = vi.fn();
    const off = d.on('turn_start', handler);
    d.emit(start);
    off();
    d.emit(start);
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('isolates a throwing handler and reports it', () => {
    const onError = vi.fn();
    const d = new EventDispatcher(onError);
    const after = vi.fn();
    d.on('turn_start', () => {
      throw new Error('renderer broke');
    });
    d.on('turn_start', after);
    expect(() => d.emit(start)).not.toThrow();
    expect(after).toHaveBeenCalledOnce();
    expect(onError).toHaveBeenCalledWith(expect.any(Error), start);
  });
});

describe('Conversation.contextWindow', () => {
  it('keeps the system prompt and trims whole exchanges from the front', () => {
    const c = new Conversation('SYS');
    c.append({ role: 'user', content: 'a'.repeat(50) });
    c.append({
      role: 'assistant',
      content: 'b'.repeat(50),
      toolCalls: [{ id: '1', name: 't', arguments: '{}' }],
    });
    c.append({ role: 'tool', toolCallId: '1', name: 't', content: 'c'.repeat(50) });
    c.append({ role: 'user', content: 'd'.repeat(10) });
    c.append({ role: 'assistant', content: 'e'.repeat(10) });
    const window = c.contextWindow(100);
    expect(window.map((m) => m.role)).toEqual(['system', 'user', 'assistant']);
    expect(c.contextWindow(10_000).map((m) => m.role)).toEqual([
      'system',
      'user',
      'assistant',
      'tool',
      'user',
      'assistant',
    ]);
  });

  it('always keeps the latest exchange even if it exceeds the budget', () => {
    const c = new Conversation();
    c.append({ role: 'user', content: 'x'.repeat(500) });
    expect(c.contextWindow(10)).toHaveLength(1);
  });
});
