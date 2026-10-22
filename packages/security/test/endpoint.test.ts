// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { describe, expect, it } from 'vitest';
import { evaluateEndpoint, parseEndpoint } from '@blackbear/security';
import type { EndpointPolicy, NormalizedEndpoint } from '@blackbear/security';

function rule(url: string): NormalizedEndpoint {
  const parsed = parseEndpoint(url);
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.endpoint;
}

const policy: EndpointPolicy = {
  allowedEndpoints: [rule('http://10.0.0.5:8000/v1'), rule('https://llm.corp.example')],
  deniedHosts: [],
  requireTls: false,
};

describe('parseEndpoint', () => {
  it('normalizes host case, default port and trailing slash', () => {
    expect(parseEndpoint('HTTPS://LLM.Corp.Example/v1/')).toEqual({
      ok: true,
      endpoint: { scheme: 'https', host: 'llm.corp.example', port: 443, path: '/v1' },
    });
  });

  it.each([
    ['not a url', 'malformed'],
    ['ftp://10.0.0.5/v1', 'unsupported_scheme'],
    ['file:///etc/passwd', 'unsupported_scheme'],
    ['http://user:pw@10.0.0.5:8000/v1', 'credentials_in_url'],
    ['http://10.0.0.5:8000/v1?x=1', 'query_or_fragment'],
    ['http://10.0.0.5:8000/v1#frag', 'query_or_fragment'],
    ['http://10.0.0.5:8000/v1?', 'query_or_fragment'],
  ])('rejects %s', (url, error) => {
    expect(parseEndpoint(url)).toEqual({ ok: false, error });
  });
});

describe('evaluateEndpoint', () => {
  it.each([
    'http://10.0.0.5:8000/v1',
    'http://10.0.0.5:8000/v1/',
    'http://10.0.0.5:8000/v1/chat/completions',
    'https://llm.corp.example/anything',
    'https://llm.corp.example:443/v1',
  ])('allows %s', (url) => {
    expect(evaluateEndpoint(url, policy).allowed).toBe(true);
  });

  it.each([
    ['http://10.0.0.5:8001/v1', 'not_allowlisted'], // different port
    ['https://10.0.0.5:8000/v1', 'not_allowlisted'], // different scheme
    ['http://10.0.0.5:8000/v1beta', 'not_allowlisted'], // not a path segment boundary
    ['http://10.0.0.5:8000/', 'not_allowlisted'], // above the allowed prefix
    ['http://10.0.0.5:8000/v1/../admin', 'not_allowlisted'], // dot segments resolved first
    ['http://llm.corp.example.evil.test/v1', 'not_allowlisted'], // suffix trick
    ['https://api.openai.com/v1', 'not_allowlisted'], // cloud is not on by default
    ['http://10.0.0.5:8000/v1?redirect=x', 'query_or_fragment'],
    ['javascript:alert(1)', 'unsupported_scheme'],
  ])('denies %s (%s)', (url, reason) => {
    expect(evaluateEndpoint(url, policy)).toMatchObject({ allowed: false, reason });
  });

  it('denies everything with an empty allowlist (default deny)', () => {
    const empty: EndpointPolicy = { allowedEndpoints: [], deniedHosts: [], requireTls: false };
    expect(evaluateEndpoint('http://127.0.0.1:8000/v1', empty)).toMatchObject({
      allowed: false,
      reason: 'not_allowlisted',
    });
  });

  it('applies deny list before the allowlist, including subdomains', () => {
    const p: EndpointPolicy = { ...policy, deniedHosts: ['corp.example'] };
    expect(evaluateEndpoint('https://llm.corp.example/v1', p)).toMatchObject({
      allowed: false,
      reason: 'denied_host',
    });
  });

  it('enforces requireTls', () => {
    const p: EndpointPolicy = { ...policy, requireTls: true };
    expect(evaluateEndpoint('http://10.0.0.5:8000/v1', p)).toMatchObject({
      allowed: false,
      reason: 'tls_required',
    });
    expect(evaluateEndpoint('https://llm.corp.example/v1', p).allowed).toBe(true);
  });
});
