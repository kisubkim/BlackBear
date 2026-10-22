// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { describe, expect, it } from 'vitest';
import { REDACTED } from '@blackbear/shared';
import { Logger, MemorySink } from '@blackbear/telemetry';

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
