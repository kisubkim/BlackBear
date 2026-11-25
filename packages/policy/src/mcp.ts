// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { z } from 'zod';
import { hostIsDenied } from './endpoint.js';
import type { ToolCategory } from './modes.js';
import type { PolicyNote } from './policy.js';

/**
 * MCP servers (ADR 0035, 0037): tools, resources and prompts from servers the
 * admin lists, reached over Streamable HTTP or started as a local process
 * (stdio). A process server runs only the admin's command, and only when its
 * files still have the hashes in the policy; it is not isolated. Each
 * server's tools run under one approval category, so they follow the mode
 * like Blackbear's own tools.
 */

/** Server names go into tool names (`mcp__<server>__<tool>`): short and plain. */
export const MCP_SERVER_NAME = /^[a-z0-9][a-z0-9-]{0,23}$/;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** Categories a server may run under; "commit" is Git's own. */
export const MCP_CATEGORIES = ['read', 'write', 'execute', 'network'] as const;

const SHA256 = /^[0-9a-f]{64}$/i;
/** An absolute path on Windows (C:\...) or POSIX (/...). */
const ABSOLUTE = /^([A-Za-z]:[\\/]|\/)/;
export const MCP_PLATFORMS = ['win32', 'linux', 'darwin'] as const;

const serverSchema = z
  .object({
    /** The server's MCP endpoint (Streamable HTTP), e.g. https://mcp.corp.local/jira/mcp. */
    url: z.string().url().max(500).optional(),
    /**
     * A local server (stdio, ADR 0037): the program to start, an absolute path
     * to an executable (not a .cmd/.bat), e.g. C:\Program Files\nodejs\node.exe.
     */
    command: z.string().regex(ABSOLUTE, '절대 경로여야 합니다').max(500).optional(),
    args: z.array(z.string().max(1000)).max(50).default([]),
    /** Working folder (absolute); default the command's folder. */
    cwd: z.string().regex(ABSOLUTE, '절대 경로여야 합니다').max(500).optional(),
    /** Files checked before every start: the command and its scripts, with their SHA-256. */
    files: z
      .array(
        z
          .object({
            path: z.string().regex(ABSOLUTE, '절대 경로여야 합니다').max(500),
            sha256: z.string().regex(SHA256, 'SHA-256(16진수 64자)이어야 합니다'),
          })
          .strict(),
      )
      .max(20)
      .default([]),
    /** Plain values for the process (not secrets). */
    env: z.record(z.string().regex(ENV_NAME), z.string().max(2000)).default({}),
    /** Process variables copied from this PC's variables (for tokens): { "JIRA_TOKEN": "JIRA_TOKEN" }. */
    envFrom: z.record(z.string().regex(ENV_NAME), z.string().regex(ENV_NAME)).default({}),
    /** Only on these systems (a policy for Windows and Linux PCs alike); unset = all. */
    platforms: z.array(z.enum(MCP_PLATFORMS)).optional(),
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
  .strict()
  .superRefine((s, ctx) => {
    if ((s.url === undefined) === (s.command === undefined)) {
      ctx.addIssue({ code: 'custom', message: 'url(HTTP) 또는 command(stdio) 중 하나만 씁니다' });
      return;
    }
    if (s.command === undefined) return;
    if (/\.(cmd|bat)$/i.test(s.command)) {
      ctx.addIssue({
        code: 'custom',
        path: ['command'],
        message:
          '.cmd·.bat은 쓸 수 없습니다(셸을 거침). node.exe 같은 실행 파일과 스크립트 경로를 쓰세요',
      });
    }
    const same = (a: string, b: string) =>
      a.replace(/\\/g, '/').toLowerCase() === b.replace(/\\/g, '/').toLowerCase();
    if (!s.files.some((f) => same(f.path, s.command ?? ''))) {
      ctx.addIssue({
        code: 'custom',
        path: ['files'],
        message: 'files에 command 파일과 그 SHA-256이 있어야 합니다(blackbear mcp hash <파일>)',
      });
    }
    if (s.apiKeyEnv !== undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['apiKeyEnv'],
        message: 'stdio 서버는 envFrom으로 넘깁니다',
      });
    }
  });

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

/** A local (stdio) server: what to start and what must not have changed. */
export interface McpStdioSpec {
  command: string;
  args: readonly string[];
  cwd: string | null;
  files: readonly { path: string; sha256: string }[];
  env: Readonly<Record<string, string>>;
  envFrom: Readonly<Record<string, string>>;
}

export interface McpServerPolicy {
  name: string;
  /** HTTP endpoint, or null for a stdio server. */
  url: string | null;
  /** Local process, or null for an HTTP server. */
  stdio: McpStdioSpec | null;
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
  platform: NodeJS.Platform = process.platform,
): McpPolicy {
  const off = new Set(user.disabled);
  const servers: McpServerPolicy[] = [];
  for (const name of Object.keys(admin.servers).sort()) {
    const s = admin.servers[name];
    if (!s || off.has(name)) continue;
    if (s.platforms && !(s.platforms as readonly string[]).includes(platform)) continue;
    const base = {
      name,
      category: s.category,
      tools: s.tools ?? null,
      description: s.description ?? null,
      timeoutMs: s.timeoutMs,
    };
    if (s.command !== undefined) {
      servers.push({
        ...base,
        url: null,
        apiKeyEnv: null,
        stdio: {
          command: s.command,
          args: s.args,
          cwd: s.cwd ?? null,
          files: s.files.map((f) => ({ path: f.path, sha256: f.sha256.toLowerCase() })),
          env: s.env,
          envFrom: s.envFrom,
        },
      });
      continue;
    }
    const url = new URL(s.url ?? '');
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
    servers.push({ ...base, url: url.toString(), stdio: null, apiKeyEnv: s.apiKeyEnv ?? null });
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
