// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { evaluateToolPermission } from '@blackbear/policy';
import type {
  ChangePreview,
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
import { createFileTool, editFileTool } from './write-tools.js';
import { gitCommitTool } from './git-commit.js';
import type { ChangeJournal } from './changes.js';
import type { ExecRunner } from './exec/runner.js';
import { runCommandTool } from './exec/run-command.js';
import { webFetchTool, webSearchTool } from './web.js';
import type { WebAccess } from './web.js';
import { askUserTool } from './ask-user.js';
import type { UserQuestionPort } from './ask-user.js';
import { delegateTasksTool } from './delegate-tasks.js';
import type { DelegatePort } from './delegate-tasks.js';
import { applyChangesTool } from './apply-changes.js';
import type { ChangeSetPort } from './apply-changes.js';
import { useSkillTool } from './skills.js';
import type { SkillPort } from './skills.js';

export interface ToolContext {
  signal: AbortSignal;
  /** Directory file tools are confined to (the CLI's working directory). */
  workspaceRoot: string;
  /** Sensitive-file patterns every file and Git tool must respect. */
  files: SensitivePathMatcher;
  opId: string;
  /** File changes of this session (last reads, backups, undo); write tools require it. */
  changes?: ChangeJournal;
  /** Where run_command runs; absent when command execution is off or unavailable. */
  exec?: ExecRunner;
  /** Web search and page fetching; absent while search is off (ADR 0009). */
  web?: WebAccess;
  /** Where ask_user questions go; absent when nobody can answer (ask, serve). */
  questions?: UserQuestionPort;
  /**
   * Asks the person whether a command may reach a host outside the allowlist
   * (ADR 0021 §3); absent when the policy refuses such hosts or nobody can answer.
   */
  askNetwork?: (host: string, port: number, signal: AbortSignal) => Promise<boolean>;
  /** The call being run (for tools that report progress against it). */
  callId?: string;
  /** Runs read-only sub-agents (delegate_tasks, ADR 0024); absent inside a sub-agent. */
  delegate?: DelegatePort;
  /** Change sets of writing sub-agents (apply_changes, ADR 0026). */
  changeSets?: ChangeSetPort;
  /** Skills the agent loaded (use_skill, ADR 0029). */
  skills?: SkillPort;
}

/**
 * A call checked and ready to run, for tools whose effect must be shown
 * before approval (writes). Preparing never changes anything.
 */
export interface PreparedCall {
  /** The change shown in the approval question and the transcript. */
  preview?: ChangePreview;
  /** What a "for this session" approval covers (default: the tool). */
  grantKey?: string;
  /** A file edit that replaces all of the existing content (an overwrite). */
  replacesAll?: boolean;
  grantLabel?: string;
  /** Text shown with the question for calls that are not file edits (a commit). */
  details?: { title: string; lines: readonly string[] };
  /** Filled in by `run` with identifiers worth auditing (never content or paths). */
  outcome?: {
    commit?: string;
    fileCount?: number;
    exitCode?: number | null;
    durationMs?: number;
    outputBytes?: number;
    commandHash?: string;
    /** web_search: hash of the query and the number of results. */
    queryHash?: string;
    resultCount?: number;
    /** web_fetch: host of the page and the HTTP status. */
    webHost?: string;
    httpStatus?: number;
  };
  /** Carries out the call after approval; returns text for the model. */
  run(): Promise<string>;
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
  /**
   * Validates the call and works out its effect without carrying it out. When
   * present, the agent asks for approval with the preview and then calls
   * `run`; `execute` is then just prepare + run.
   */
  prepare?(args: unknown, ctx: ToolContext): Promise<PreparedCall>;
  /** One-line description of a successful result for the screen (default: its length). */
  summarizeResult?(output: string): string;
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

  /** Takes a tool out again (MCP servers connected anew, ADR 0037). */
  unregister(name: string): void {
    this.tools.delete(name);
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
 * still needs an admin allowlist entry before a model can use it, and the
 * write tools also need a mode that allows writing and an approval.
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
    editFileTool,
    createFileTool,
    gitCommitTool,
    runCommandTool,
    webSearchTool,
    webFetchTool,
    askUserTool,
    delegateTasksTool,
    applyChangesTool,
    useSkillTool,
  ];
}
