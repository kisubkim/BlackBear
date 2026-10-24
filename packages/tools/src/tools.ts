// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { evaluateToolPermission } from '@blackbear/policy';
import type {
  SensitivePathMatcher,
  EffectivePolicy,
  ToolCapability,
  ToolCategory,
  ToolContextScope,
  ToolDecision,
  ToolTrust,
} from '@blackbear/policy';
import type { ToolSpec } from '@blackbear/providers';
import { globFilesTool, listDirTool, readFileTool, searchTextTool } from './fs-tools.js';
import { gitDiffTool, gitLogTool, gitStatusTool } from './git-tools.js';

export interface ToolContext {
  signal: AbortSignal;
  /** Directory file tools are confined to (the CLI's working directory). */
  workspaceRoot: string;
  /** Sensitive-file patterns every file and Git tool must respect. */
  files: SensitivePathMatcher;
  opId: string;
}

export interface Tool {
  spec: ToolSpec;
  trust: ToolTrust;
  /** Effect class used by modes and (later) approvals. */
  category: ToolCategory;
  capabilities: readonly ToolCapability[];
  /**
   * One-line description of a call for approval prompts and the screen
   * (e.g. the path). Display only: never logged.
   */
  summarize?(args: unknown): string;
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

/**
 * Built-in tools. None of them executes commands or starts a process; each
 * still needs an admin allowlist entry before a model can use it.
 */
export function builtinTools(): Tool[] {
  return [
    currentTimeTool,
    readFileTool,
    listDirTool,
    globFilesTool,
    searchTextTool,
    gitStatusTool,
    gitDiffTool,
    gitLogTool,
  ];
}
