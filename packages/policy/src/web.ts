// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import type { PolicyNote } from './policy.js';

/**
 * Web search and page fetching (ADR 0009). Off unless the admin policy names
 * a search server; the user then turns it on per session (`/search on`).
 *
 * The search server (SearXNG) is a separate service reached over HTTP; its
 * engines are limited by the admin. Pages are fetched by Blackbear itself,
 * only from addresses that came from search results or the user's own
 * messages, never from private networks.
 */

export type SearchProvider = 'searxng' | 'brave' | 'google';

/** Default API addresses of the hosted services. */
export const SEARCH_API_URL: Readonly<Record<Exclude<SearchProvider, 'searxng'>, string>> = {
  brave: 'https://api.search.brave.com/res/v1/web/search',
  google: 'https://www.googleapis.com/customsearch/v1',
};

export interface SearchService {
  provider: SearchProvider;
  /** SearXNG base URL, or the API address (http or https). */
  url: string;
  /** SearXNG only: engines requested; empty = the server's defaults. */
  engines: readonly string[];
  /** Environment variable with the API key (brave, google). */
  apiKeyEnv?: string;
  /** Google Programmable Search engine id. */
  cx?: string;
}

export interface WebSearchPolicy extends SearchService {
  maxResults: number;
  /** Tried in order when the services before fail. */
  fallbacks: readonly SearchService[];
}

export interface WebFetchPolicy {
  enabled: boolean;
  /** Domains (and their subdomains) never fetched. */
  deny: readonly string[];
  maxBytes: number;
}

export interface WebPolicy {
  /** Null when web search is not configured (the web tools are then not offered). */
  search: WebSearchPolicy | null;
  fetch: WebFetchPolicy;
}

export const WEB_DISABLED: WebPolicy = {
  search: null,
  fetch: { enabled: false, deny: [], maxBytes: 0 },
};

interface SearchServiceInput {
  provider: SearchProvider;
  url?: string | undefined;
  engines: string[];
  apiKeyEnv?: string | undefined;
  cx?: string | undefined;
}

export interface WebPolicyInput {
  search?: (SearchServiceInput & { maxResults: number }) | undefined;
  fallback?: SearchServiceInput[] | undefined;
  fetch: { enabled: boolean; deny: string[]; maxBytes: number };
}

/** One service checked; null (with a note) when it cannot be used. */
function resolveService(
  input: SearchServiceInput,
  where: string,
  notes: PolicyNote[],
): SearchService | null {
  const raw =
    input.url ?? (input.provider === 'searxng' ? undefined : SEARCH_API_URL[input.provider]);
  if (raw === undefined) {
    notes.push({ kind: 'admin_entry_invalid', detail: `${where}.url: SearXNG 주소가 필요합니다` });
    return null;
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    notes.push({ kind: 'admin_entry_invalid', detail: `${where}.url: ${raw.slice(0, 80)}` });
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    notes.push({ kind: 'admin_entry_invalid', detail: `${where}.url: http(s)만 가능` });
    return null;
  }
  if (input.provider !== 'searxng' && !input.apiKeyEnv) {
    notes.push({
      kind: 'admin_entry_invalid',
      detail: `${where}: ${input.provider}는 apiKeyEnv가 필요합니다`,
    });
    return null;
  }
  if (input.provider === 'google' && !input.cx) {
    notes.push({
      kind: 'admin_entry_invalid',
      detail: `${where}: google은 cx(검색 엔진 ID)가 필요합니다`,
    });
    return null;
  }
  return {
    provider: input.provider,
    url: url.toString().replace(/\/+$/, ''),
    engines: [...new Set(input.engines)].sort(),
    ...(input.apiKeyEnv ? { apiKeyEnv: input.apiKeyEnv } : {}),
    ...(input.cx ? { cx: input.cx } : {}),
  };
}

/** Validates the admin's web settings; unusable services are left out with a note. */
export function resolveWeb(input: WebPolicyInput, notes: PolicyNote[]): WebPolicy {
  const search = input.search;
  if (!search) return WEB_DISABLED;
  const services = [
    resolveService(search, 'web.search', notes),
    ...(input.fallback ?? []).map((f, i) => resolveService(f, `web.fallback[${i}]`, notes)),
  ].filter((s): s is SearchService => s !== null);
  const [first, ...rest] = services;
  if (!first) return WEB_DISABLED;
  return {
    search: { ...first, maxResults: search.maxResults, fallbacks: rest },
    fetch: {
      enabled: input.fetch.enabled,
      deny: [...new Set(input.fetch.deny.map((d) => d.toLowerCase().replace(/^\.+/, '')))].sort(),
      maxBytes: input.fetch.maxBytes,
    },
  };
}
