// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { realpath, stat, open } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { BlackbearError, ErrorCode } from '@blackbear/shared';
import { evaluateToolPermission } from '@blackbear/policy';
import type {
  EffectivePolicy,
  ToolCapability,
  ToolCategory,
  ToolContextScope,
  ToolDecision,
  ToolTrust,
} from '@blackbear/policy';
import type { ToolSpec } from '@blackbear/providers';

export interface ToolContext {
  signal: AbortSignal;
  /** Directory file tools are confined to (the CLI's working directory). */
  workspaceRoot: string;
  opId: string;
}

export interface Tool {
  spec: ToolSpec;
  trust: ToolTrust;
  /** Effect class used by modes and (later) approvals. */
  category: ToolCategory;
  capabilities: readonly ToolCapability[];
  /** Receives the parsed JSON arguments; must validate them itself. Returns text for the model. */
  execute(args: unknown, ctx: ToolContext): Promise<string>;
}

export class ToolRegistry {
  private readonly tools = new Map<string, Tool>();

  constructor(tools: readonly Tool[] = []) {
    for (const tool of tools) this.register(tool);
  }

  register(tool: Tool): void {
    if (this.tools.has(tool.spec.name)) throw new Error(`duplicate tool: ${tool.spec.name}`);
    this.tools.set(tool.spec.name, tool);
  }

  get(name: string): Tool | undefined {
    return this.tools.get(name);
  }

  list(): Tool[] {
    return [...this.tools.values()];
  }

  check(tool: Tool, policy: EffectivePolicy, scope: ToolContextScope): ToolDecision {
    return evaluateToolPermission(
      {
        name: tool.spec.name,
        trust: tool.trust,
        category: tool.category,
        capabilities: tool.capabilities,
      },
      policy,
      scope,
    );
  }

  /** Only tools allowed for this model and mode are advertised to the model. */
  allowedSpecs(policy: EffectivePolicy, scope: ToolContextScope): ToolSpec[] {
    return this.list()
      .filter((tool) => this.check(tool, policy, scope).allowed)
      .map((tool) => tool.spec);
  }
}

function argsError(message: string): BlackbearError {
  return new BlackbearError(ErrorCode.ToolArgsInvalid, message);
}

export const currentTimeTool: Tool = {
  spec: {
    name: 'current_time',
    description: '현재 날짜와 시간(ISO 8601, 로컬 시간대 포함)을 반환합니다.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
  },
  trust: 'builtin',
  category: 'read',
  capabilities: ['time.read'],
  execute: () => {
    const now = new Date();
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return Promise.resolve(
      JSON.stringify({ iso: now.toISOString(), timeZone: zone, local: now.toString() }),
    );
  },
};

const READ_FILE_MAX_BYTES = 64 * 1024;

/**
 * Reads a text file inside the workspace. Paths are resolved through
 * `realpath`, so symlinks cannot escape the workspace root.
 */
export const readFileTool: Tool = {
  spec: {
    name: 'read_file',
    description: `작업 디렉터리 안의 텍스트 파일을 읽습니다 (최대 ${READ_FILE_MAX_BYTES / 1024}KB).`,
    parameters: {
      type: 'object',
      properties: { path: { type: 'string', description: '작업 디렉터리 기준 상대 경로' } },
      required: ['path'],
      additionalProperties: false,
    },
  },
  trust: 'builtin',
  category: 'read',
  capabilities: ['fs.read'],
  async execute(args, ctx) {
    const path = (args as { path?: unknown } | null)?.path;
    if (typeof path !== 'string' || path === '') throw argsError('path 인자가 필요합니다.');
    const root = await realpath(ctx.workspaceRoot);
    let target: string;
    try {
      target = await realpath(resolve(root, path));
    } catch {
      throw new BlackbearError(ErrorCode.ToolFailed, '파일을 찾을 수 없습니다.');
    }
    const rel = relative(root, target);
    if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
      throw new BlackbearError(ErrorCode.ToolFailed, '작업 디렉터리 밖의 파일은 읽을 수 없습니다.');
    }
    const info = await stat(target);
    if (!info.isFile()) throw new BlackbearError(ErrorCode.ToolFailed, '일반 파일이 아닙니다.');
    const handle = await open(target, 'r');
    try {
      const buffer = Buffer.alloc(Math.min(info.size, READ_FILE_MAX_BYTES));
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      const text = buffer.subarray(0, bytesRead).toString('utf8');
      return info.size > READ_FILE_MAX_BYTES
        ? `${text}\n…[${info.size - READ_FILE_MAX_BYTES} bytes truncated]`
        : text;
    } finally {
      await handle.close();
    }
  },
};

/** Phase 1 built-ins. None of them executes commands; each still needs an admin allowlist entry. */
export function builtinTools(): Tool[] {
  return [currentTimeTool, readFileTool];
}
