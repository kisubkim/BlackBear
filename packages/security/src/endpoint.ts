// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

/**
 * Endpoint allowlist validation.
 *
 * This is an application-level check: it decides which URLs Blackbear itself
 * will send requests to. It does not stop other processes (or a compromised
 * dependency) from opening sockets; that needs OS/network-level enforcement.
 */

export interface NormalizedEndpoint {
  scheme: 'http' | 'https';
  /** Lowercased host name or IP literal (IPv6 in brackets). */
  host: string;
  port: number;
  /** Path without trailing slash; '' for the root. */
  path: string;
}

export type EndpointParseError =
  'malformed' | 'unsupported_scheme' | 'credentials_in_url' | 'query_or_fragment' | 'missing_host';

export type EndpointParseResult =
  { ok: true; endpoint: NormalizedEndpoint } | { ok: false; error: EndpointParseError };

const DEFAULT_PORT = { http: 80, https: 443 } as const;

export function parseEndpoint(raw: string): EndpointParseResult {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return { ok: false, error: 'malformed' };
  }
  const scheme = url.protocol.slice(0, -1);
  if (scheme !== 'http' && scheme !== 'https') return { ok: false, error: 'unsupported_scheme' };
  if (url.username !== '' || url.password !== '') return { ok: false, error: 'credentials_in_url' };
  if (url.search !== '' || url.hash !== '' || raw.includes('?') || raw.includes('#')) {
    return { ok: false, error: 'query_or_fragment' };
  }
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (host === '') return { ok: false, error: 'missing_host' };
  const port = url.port === '' ? DEFAULT_PORT[scheme] : Number(url.port);
  // WHATWG URL already resolved dot segments; drop trailing slashes.
  const path = url.pathname.replace(/\/+$/, '');
  return { ok: true, endpoint: { scheme, host, port, path } };
}

export function formatEndpoint(e: NormalizedEndpoint): string {
  return `${e.scheme}://${e.host}:${e.port}${e.path}`;
}

/**
 * A rule matches when scheme, host and port are identical and the endpoint
 * path equals the rule path or lies below it on a segment boundary
 * (`/v1` matches `/v1/chat` but not `/v1beta`). No wildcards.
 */
export function endpointMatches(endpoint: NormalizedEndpoint, rule: NormalizedEndpoint): boolean {
  if (
    endpoint.scheme !== rule.scheme ||
    endpoint.host !== rule.host ||
    endpoint.port !== rule.port
  ) {
    return false;
  }
  return (
    rule.path === '' || endpoint.path === rule.path || endpoint.path.startsWith(`${rule.path}/`)
  );
}

/** `example.com` denies `example.com` and every subdomain of it. */
export function hostIsDenied(host: string, deniedHosts: readonly string[]): boolean {
  return deniedHosts.some((entry) => {
    const denied = entry.toLowerCase().replace(/^\.+|\.+$/g, '');
    return denied !== '' && (host === denied || host.endsWith(`.${denied}`));
  });
}

export type EndpointDenyReason =
  EndpointParseError | 'denied_host' | 'tls_required' | 'not_allowlisted';

export type EndpointDecision =
  | { allowed: true; endpoint: NormalizedEndpoint; rule: NormalizedEndpoint }
  | { allowed: false; reason: EndpointDenyReason; endpoint?: NormalizedEndpoint };

export interface EndpointPolicy {
  allowedEndpoints: readonly NormalizedEndpoint[];
  deniedHosts: readonly string[];
  requireTls: boolean;
}

/** Default deny: anything not explicitly allowlisted is rejected. */
export function evaluateEndpoint(raw: string, policy: EndpointPolicy): EndpointDecision {
  const parsed = parseEndpoint(raw);
  if (!parsed.ok) return { allowed: false, reason: parsed.error };
  const endpoint = parsed.endpoint;
  if (hostIsDenied(endpoint.host, policy.deniedHosts)) {
    return { allowed: false, reason: 'denied_host', endpoint };
  }
  if (policy.requireTls && endpoint.scheme !== 'https') {
    return { allowed: false, reason: 'tls_required', endpoint };
  }
  const rule = policy.allowedEndpoints.find((r) => endpointMatches(endpoint, r));
  if (!rule) return { allowed: false, reason: 'not_allowlisted', endpoint };
  return { allowed: true, endpoint, rule };
}

export const ENDPOINT_REASON_TEXT: Record<EndpointDenyReason, string> = {
  malformed: 'URL 형식이 올바르지 않습니다',
  unsupported_scheme: 'http 또는 https만 허용됩니다',
  credentials_in_url: 'URL에 사용자 정보(user:pass@)를 넣을 수 없습니다',
  query_or_fragment: 'URL에 쿼리(?)나 프래그먼트(#)를 넣을 수 없습니다',
  missing_host: '호스트가 없습니다',
  denied_host: '관리자 정책이 차단한 호스트입니다',
  tls_required: '관리자 정책상 https만 허용됩니다',
  not_allowlisted: '허용 목록(allowlist)에 없는 엔드포인트입니다',
};
