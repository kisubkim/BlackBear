// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { describe, expect, it } from 'vitest';
import { REDACTED, redact, scrubString } from '@blackbear/shared';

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
