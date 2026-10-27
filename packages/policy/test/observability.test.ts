// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { describe, expect, it } from 'vitest';
import { AdminPolicySchema, UserConfigSchema, resolveTelemetry } from '@blackbear/policy';
import type { PolicyNote } from '@blackbear/policy';
import { policyFrom } from './helpers.js';

const otlp = { headersEnv: {}, timeoutMs: 5_000, intervalMs: 60_000 };
const open = { requireTls: false, deniedHosts: [] };

describe('telemetry policy (ADR 0011)', () => {
  it('sends nothing unless the admin names a collector', () => {
    expect(policyFrom({ schemaVersion: 3 }).telemetry.otlp).toBeNull();
    const notes: PolicyNote[] = [];
    expect(resolveTelemetry({}, open, true, notes).otlp).toBeNull();
    expect(notes).toEqual([]);
  });

  it('uses the collector the admin names, with the OTLP paths', () => {
    const policy = policyFrom({
      schemaVersion: 3,
      telemetry: {
        otlp: {
          endpoint: 'https://otel.corp.local:4318/',
          headersEnv: { authorization: 'OTEL_TOKEN' },
        },
      },
    });
    expect(policy.telemetry.otlp).toEqual({
      endpoint: 'https://otel.corp.local:4318',
      tracesUrl: 'https://otel.corp.local:4318/v1/traces',
      metricsUrl: 'https://otel.corp.local:4318/v1/metrics',
      logsUrl: 'https://otel.corp.local:4318/v1/logs',
      auditLogs: false,
      headersEnv: { authorization: 'OTEL_TOKEN' },
      timeoutMs: 5_000,
      intervalMs: 60_000,
    });
  });

  it('turns export off for a bad URL, plain http under requireTls and denied hosts', () => {
    const notes: PolicyNote[] = [];
    expect(
      resolveTelemetry({ otlp: { ...otlp, endpoint: 'not a url' } }, open, true, notes).otlp,
    ).toBeNull();
    expect(
      resolveTelemetry({ otlp: { ...otlp, endpoint: 'ftp://h/' } }, open, true, notes).otlp,
    ).toBeNull();
    expect(
      resolveTelemetry(
        { otlp: { ...otlp, endpoint: 'http://otel.corp.local:4318' } },
        { requireTls: true, deniedHosts: [] },
        true,
        notes,
      ).otlp,
    ).toBeNull();
    expect(
      resolveTelemetry(
        { otlp: { ...otlp, endpoint: 'https://otel.evil.example' } },
        { requireTls: false, deniedHosts: ['evil.example'] },
        true,
        notes,
      ).otlp,
    ).toBeNull();
    expect(notes.map((n) => n.kind)).toEqual([
      'admin_entry_invalid',
      'admin_entry_invalid',
      'admin_entry_invalid',
      'admin_entry_denied_host',
    ]);
  });

  it('lets the user turn export off but not on', () => {
    const notes: PolicyNote[] = [];
    const input = { otlp: { ...otlp, endpoint: 'https://otel.corp.local' } };
    expect(resolveTelemetry(input, open, false, notes).otlp).toBeNull();
    expect(UserConfigSchema.safeParse({ telemetry: { otlp: {} } }).success).toBe(false);
    expect(
      AdminPolicySchema.safeParse({
        schemaVersion: 3,
        telemetry: { otlp: { endpoint: 'https://x', headersEnv: { 'bad header': 'X' } } },
      }).success,
    ).toBe(false);
  });
});

describe('log retention (ADR 0011)', () => {
  it('caps the user retention at the admin maximum', () => {
    const policy = policyFrom(
      { schemaVersion: 3, logging: { maxRetentionDays: 14 } },
      { logging: { retentionDays: 90, maxFileMB: 5 } },
    );
    expect(policy.logging).toEqual({
      retentionDays: 14,
      maxRetentionDays: 14,
      maxFileBytes: 5 * 1024 * 1024,
    });
    expect(policy.notes).toContainEqual({
      kind: 'user_limit_capped',
      detail: 'logging.retentionDays 90 → 14',
    });
    expect(policyFrom({ schemaVersion: 3 }).logging.retentionDays).toBe(30);
  });
});
