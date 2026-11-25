// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { z } from 'zod';
import { hostIsDenied } from './endpoint.js';
import type { ToolCategory } from './modes.js';
import type { PolicyNote } from './policy.js';

/**
 * MCP servers (ADR 0035): tools from servers the admin lists, reached over
 * Streamable HTTP. Stage 1 starts no processes (no stdio servers). Each
 * server's tools run under one approval category, so they follow the mode
 * like Blackbear's own tools.
 */

/** Server names go into tool names (`mcp__<server>__<tool>`): short and plain. */
export const MCP_SERVER_NAME = /^[a-z0-9][a-z0-9-]{0,23}$/;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** Categories a server may run under; "commit" is Git's own. */
export const MCP_CATEGORIES = ['read', 'write', 'execute', 'network'] as const;

const serverSchema = z
  .object({
    /** The server's MCP endpoint (Streamable HTTP), e.g. https://mcp.corp.local/jira/mcp. */
    url: z.string().url().max(500),
    /** What its tools do, for modes and approvals. Unknown effects: "execute" (the default). */
    category: z.enum(MCP_CATEGORIES).default('execute'),
    /** Only these of its tools (their MCP names); unset = all it lists. */
    tools: z.array(z.string().min(1).max(128)).max(200).optional(),
    /** Environment variable holding a bearer token; never the token itself. */
    apiKeyEnv: z.string().regex(ENV_NAME, '환경 변수 이름 형식이어야 합니다').optional(),
    /** Shown to the person (/mcp). */
    description: z.string().max(200).optional(),
    timeoutMs: z.number().int().min(1000).max(300_000).default(60_000),
  })
  .strict();

export const mcpAdminSchema = z
  .object({
    servers: z
      .record(z.string().regex(MCP_SERVER_NAME, '영문 소문자·숫자·- 24자 이내'), serverSchema)
      .default({}),
  })
  .strict();

export const mcpUserSchema = z
  .object({
    /** Servers of the admin policy this person leaves out. */
    disabled: z.array(z.string().min(1).max(64)).default([]),
  })
  .strict();

export interface McpServerPolicy {
  name: string;
  url: string;
  category: ToolCategory;
  /** Allowed tool names (MCP names), or null for all the server lists. */
  tools: readonly string[] | null;
  apiKeyEnv: string | null;
  description: string | null;
  timeoutMs: number;
}

export interface McpPolicy {
  servers: readonly McpServerPolicy[];
}

export const MCP_OFF: McpPolicy = { servers: [] };

/** The admin's servers, less those the user turned off or the network rules refuse. */
export function resolveMcp(
  admin: z.infer<typeof mcpAdminSchema>,
  user: z.infer<typeof mcpUserSchema>,
  network: { requireTls: boolean; deniedHosts: readonly string[] },
  notes: PolicyNote[],
): McpPolicy {
  const off = new Set(user.disabled);
  const servers: McpServerPolicy[] = [];
  for (const name of Object.keys(admin.servers).sort()) {
    const s = admin.servers[name];
    if (!s || off.has(name)) continue;
    const url = new URL(s.url);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') {
      notes.push({
        kind: 'admin_entry_invalid',
        detail: `mcp.servers.${name}: http(s) 주소가 아님`,
      });
      continue;
    }
    if (network.requireTls && url.protocol !== 'https:') {
      notes.push({
        kind: 'admin_entry_invalid',
        detail: `mcp.servers.${name}: network.model.requireTls 때문에 https만 가능`,
      });
      continue;
    }
    if (url.username !== '' || url.password !== '') {
      notes.push({ kind: 'admin_entry_invalid', detail: `mcp.servers.${name}: 주소에 계정 정보` });
      continue;
    }
    if (hostIsDenied(url.hostname.toLowerCase(), network.deniedHosts)) {
      notes.push({
        kind: 'admin_entry_denied_host',
        detail: `mcp.servers.${name}: ${url.hostname}`,
      });
      continue;
    }
    servers.push({
      name,
      url: s.url,
      category: s.category,
      tools: s.tools ?? null,
      apiKeyEnv: s.apiKeyEnv ?? null,
      description: s.description ?? null,
      timeoutMs: s.timeoutMs,
    });
  }
  return { servers };
}

/** `mcp__<server>__<tool>`, as the model sees it (letters, digits, _ and -, 64 at most). */
export function mcpToolName(server: string, tool: string): string {
  const safe = tool.replace(/[^A-Za-z0-9_-]/g, '_');
  return `mcp__${server}__${safe}`.slice(0, 64);
}

/** The server a tool name belongs to, or null for a name that is not an MCP tool. */
export function mcpServerOf(toolName: string): string | null {
  const m = /^mcp__([a-z0-9-]+)__/.exec(toolName);
  return m ? (m[1] ?? null) : null;
}
