// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { describe, expect, it } from 'vitest';
import { describeMode, evaluateToolPermission, parseAdminPolicy } from '@blackbear/policy';
import type { ModelProfile } from '@blackbear/policy';
import { policyFrom } from './helpers.js';

const ADMIN = {
  schemaVersion: 3,
  modelProfiles: { '*': { maxMode: 'auto' } },
  tools: { allowed: ['web_search'] },
};
const withWeb = (web: unknown) => ({ ...ADMIN, web });
const search = {
  name: 'web_search',
  trust: 'builtin' as const,
  category: 'network' as const,
  capabilities: ['web.access' as const],
};

describe('web search policy (ADR 0009)', () => {
  it('is off without a search server, and without an admin policy', () => {
    expect(policyFrom(ADMIN).web.search).toBeNull();
    expect(policyFrom(null).web.search).toBeNull();
    expect(policyFrom(null).approval.network).toBe('deny');
    const profile = policyFrom(ADMIN).models.profiles['*'] as ModelProfile;
    expect(evaluateToolPermission(search, policyFrom(ADMIN), { profile, mode: 'auto' })).toEqual({
      allowed: false,
      reason: 'web_disabled',
    });
  });

  it('takes the server, engines and fetch limits from the admin', () => {
    const p = policyFrom(
      withWeb({
        search: { url: 'http://127.0.0.1:18080/', engines: ['google', 'google'] },
        fetch: { deny: ['.Corp.Example'] },
      }),
    );
    expect(p.web).toEqual({
      search: {
        provider: 'searxng',
        url: 'http://127.0.0.1:18080',
        engines: ['google'],
        maxResults: 8,
        fallbacks: [],
      },
      fetch: { enabled: true, deny: ['corp.example'], maxBytes: 2_000_000 },
    });
    const profile = p.models.profiles['*'] as ModelProfile;
    // Search runs in every mode, Plan included, without a question (the user's /search is the consent).
    for (const mode of ['plan', 'manual'] as const) {
      expect(evaluateToolPermission(search, p, { profile, mode })).toEqual({ allowed: true });
    }
    expect(describeMode('plan', p.approval, new Set(['read', 'network'] as const))).toBe(
      '읽기 자동 · 웹 검색 자동',
    );
    const asking = policyFrom({
      ...withWeb({ search: { url: 'http://s' } }),
      modes: { approval: { network: 'ask' } },
    });
    expect(describeMode('auto', asking.approval, new Set(['network'] as const))).toBe(
      '웹 검색 승인',
    );
  });

  it('turns web access off for an unusable address and rejects unknown fields', () => {
    const p = policyFrom(withWeb({ search: { url: 'file:///etc/passwd' } }));
    expect(p.web.search).toBeNull();
    expect(p.notes.some((n) => n.detail.startsWith('web.search.url'))).toBe(true);
    // A hosted service without its key (or Google without cx) is left out with a note.
    const keyless = policyFrom(withWeb({ search: { url: 'http://s', provider: 'google' } }));
    expect(keyless.web.search).toBeNull();
    expect(keyless.notes.some((n) => n.detail.includes('apiKeyEnv'))).toBe(true);
    expect(
      parseAdminPolicy(withWeb({ search: { url: 'http://s', provider: 'bing' } })).success,
    ).toBe(false);
    expect(parseAdminPolicy(withWeb({ proxy: 'http://p' })).success).toBe(false);
    expect(parseAdminPolicy(withWeb({ search: { url: 'http://s', maxResults: 50 } })).success).toBe(
      false,
    );
  });
});
