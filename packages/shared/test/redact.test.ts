// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { describe, expect, it } from 'vitest';
import { Logger, MemorySink, REDACTED, redact, scrubString } from '@blackbear/shared';

describe('redact', () => {
  it('replaces secret-named fields', () => {
    const out = redact({
      apiKey: 'abc',
      Authorization: 'Bearer x',
      password: 'p',
      nested: { client_secret: 's' },
    });
    expect(out).toEqual({
      apiKey: REDACTED,
      Authorization: REDACTED,
      password: REDACTED,
      nested: { client_secret: REDACTED },
    });
  });

  it('omits content fields but keeps their length', () => {
    const out = redact({
      prompt: 'my secret source code',
      messages: [1, 2, 3],
      status: 200,
    }) as Record<string, unknown>;
    expect(out['prompt']).toBe('[OMITTED len=21]');
    expect(out['messages']).toBe('[OMITTED items=3]');
    expect(out['status']).toBe(200);
  });

  it('keeps numeric counters under secret-like keys', () => {
    expect(redact({ promptTokens: 12, completionTokens: 3 })).toEqual({
      promptTokens: 12,
      completionTokens: 3,
    });
  });

  it('scrubs secret patterns inside free-form strings', () => {
    const text = scrubString(
      'call http://user:hunter2@host:8000/v1?api_key=k123&x=1 with Bearer abc.def and sk-ABCDEFGH12345678',
    );
    expect(text).not.toContain('hunter2');
    expect(text).not.toContain('k123');
    expect(text).not.toContain('abc.def');
    expect(text).not.toContain('sk-ABCDEFGH12345678');
    expect(text).toContain('x=1');
  });

  it('drops error messages, keeping name and code', () => {
    const err = Object.assign(new Error('payload: SELECT * FROM secrets'), {
      code: 'ECONNREFUSED',
    });
    expect(redact({ err })).toEqual({ err: { name: 'Error', code: 'ECONNREFUSED' } });
  });

  it('handles cycles and depth', () => {
    const a: Record<string, unknown> = { name: 'a' };
    a['self'] = a;
    expect(redact(a)).toEqual({ name: 'a', self: '[Circular]' });
  });
});

describe('Logger', () => {
  it('redacts data and filters by level', () => {
    const sink = new MemorySink();
    const logger = new Logger({ level: 'info', sink, now: () => new Date(0) });
    logger.debug('skipped');
    logger.info('provider.request', {
      opId: 'op_1',
      code: 'BB_X',
      data: { token: 't', content: 'hello' },
    });
    expect(sink.records).toEqual([
      {
        ts: '1970-01-01T00:00:00.000Z',
        level: 'info',
        category: 'diagnostic',
        event: 'provider.request',
        opId: 'op_1',
        code: 'BB_X',
        data: { token: REDACTED, content: '[OMITTED len=5]' },
      },
    ]);
  });

  it('writes security records regardless of level, except when silent', () => {
    const sink = new MemorySink();
    new Logger({ level: 'error', sink }).security('info', 'security.tool.allowed');
    new Logger({ level: 'silent', sink }).security('warn', 'security.tool.denied');
    expect(sink.records.map((r) => [r.category, r.event])).toEqual([
      ['security', 'security.tool.allowed'],
    ]);
  });
});
