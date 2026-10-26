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

export interface WebSearchPolicy {
  provider: 'searxng';
  /** Base URL of the SearXNG instance (http or https). */
  url: string;
  /** Engines requested from SearXNG; empty = the server's defaults. */
  engines: readonly string[];
  maxResults: number;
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

export interface WebPolicyInput {
  search?: { provider: 'searxng'; url: string; engines: string[]; maxResults: number } | undefined;
  fetch: { enabled: boolean; deny: string[]; maxBytes: number };
}

/** Validates the admin's web settings; an unusable search URL turns web access off with a note. */
export function resolveWeb(input: WebPolicyInput, notes: PolicyNote[]): WebPolicy {
  const search = input.search;
  if (!search) return WEB_DISABLED;
  let url: URL;
  try {
    url = new URL(search.url);
  } catch {
    notes.push({
      kind: 'admin_entry_invalid',
      detail: `web.search.url: ${search.url.slice(0, 80)}`,
    });
    return WEB_DISABLED;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    notes.push({ kind: 'admin_entry_invalid', detail: `web.search.url: http(s)만 가능` });
    return WEB_DISABLED;
  }
  return {
    search: {
      provider: search.provider,
      url: url.toString().replace(/\/+$/, ''),
      engines: [...new Set(search.engines)].sort(),
      maxResults: search.maxResults,
    },
    fetch: {
      enabled: input.fetch.enabled,
      deny: [...new Set(input.fetch.deny.map((d) => d.toLowerCase().replace(/^\.+/, '')))].sort(),
      maxBytes: input.fetch.maxBytes,
    },
  };
}
