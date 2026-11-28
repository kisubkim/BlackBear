// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

/**
 * Message shapes of the editor protocol (docs/EDITOR_PROTOCOL.md), written
 * out here because the extension talks to the installed Blackbear only over
 * the protocol and never imports its packages. The compatibility test runs
 * this client against the real engine server.
 */

/** Protocol versions this extension understands. */
export const SUPPORTED_PROTOCOL_VERSIONS: readonly number[] = [1];

export interface ExecInfo {
  label: string;
  /** "L0" means no isolation: always shown as "격리 없음". */
  level: string;
}

export interface ServerState {
  model: string;
  mode: string;
  modes: string[];
  exec: ExecInfo | null;
  sessionId: string | null;
  /** Model, mode or server changes held until the running answer ends (0.10.7+). */
  pending?: { model?: string; mode?: string; server?: string };
}

/** `setMode` result: moving into or out of research mode empties the conversation. */
export interface SetModeResult extends ServerState {
  conversationReset?: boolean;
}

export interface InitializeResult extends ServerState {
  protocolVersion: number;
  version: string;
  workspace: string;
  resumedMessages: number;
  /** Additions the server supports (0.7.0+): "questions", "sessions". */
  features?: string[];
  /** The conversation the server resumed, if any. */
  messages?: ShownMessage[];
}

/** A saved LLM server connection (ADR 0042, feature "settings"). */
export interface ServerEntry {
  name: string;
  server: string;
  baseUrl: string;
  model?: string;
  toolCalling?: boolean;
  current: boolean;
  /** Why the policy does not allow this address now. */
  denied?: string;
}

/** A model of a saved connection (or of the current unsaved server). */
export interface ModelEntry {
  id: string;
  allowed: boolean;
  connection?: string;
  current?: boolean;
}

export interface ServersResult extends ServerState {
  servers: ServerEntry[];
}

export interface ModelsResult extends ServerState {
  models: ModelEntry[];
}

export interface AddServerResult extends ServersResult {
  name: string;
  /** What was detected (server kind, model, tool calling, context window). */
  notes: string[];
}

/** A user setting as /config shows it (ADR 0042 stage 2). */
export interface ConfigEntry {
  key: string;
  label: string;
  mine: string;
  admin: string;
  effective: string;
  applies: string;
  values: string;
  input?: { value: string; choices?: { value: string; label: string }[] };
}

export interface ConfigResult extends ServerState {
  settings: ConfigEntry[];
  /** Admin-only items: shown, never changed here. */
  adminRows: { label: string; value: string }[];
  paths: { user: string; admin: string };
}

export interface SetConfigResult extends ConfigResult {
  message: string;
}

export interface PolicyResult {
  text: string;
  adminRows: { label: string; value: string }[];
  paths: { user: string; admin: string };
}

/** A skill the model can read (ADR 0042 stage 3, feature "panels"). */
export interface SkillEntry {
  name: string;
  /** admin (company), user (mine), project. */
  source: string;
  description: string;
  /** The address it came from, for skills added from an address. */
  url?: string;
}

export interface SkillsResult {
  skills: SkillEntry[];
  /** skillAdd: the names put in place. */
  added?: string[];
  /** skillUpdate: what happened to each. */
  lines?: string[];
}

export interface SkillPreview {
  skills: { name: string; description: string; files: number }[];
  /** Names already taken by a skill of another origin: nothing is put in place then. */
  conflicts: string[];
}

/** An MCP server of the admin policy and how it is doing. */
export interface McpServer {
  name: string;
  url: string;
  kind: 'http' | 'stdio';
  category: string;
  description: string | null;
  tools: string[];
  resources: boolean;
  prompts: boolean;
  error: string | null;
}

export interface McpResult {
  servers: McpServer[];
}

export interface McpPromptsResult {
  servers: {
    server: string;
    prompts: {
      name: string;
      description: string;
      arguments: { name: string; description: string; required: boolean }[];
    }[];
    error: string | null;
  }[];
}

export interface UsageResult extends ServerState {
  rows: { label: string; value: string }[];
}

/** User and assistant text of a saved conversation. */
export interface ShownMessage {
  role: 'user' | 'assistant';
  text: string;
}

export interface SessionInfo {
  id: string;
  title: string;
  preview: string;
  updatedAt: string;
  messageCount: number;
  model: string;
  sameWorkspace: boolean;
  current: boolean;
}

export interface SessionList {
  persistence: boolean;
  sessions: SessionInfo[];
}

export interface ResumeResult extends ServerState {
  messages: ShownMessage[];
}

/** A model question (ask_user, ADR 0019). */
export interface UserQuestion {
  question: string;
  options: string[];
}

export type QuestionAnswer =
  { kind: 'choice'; index: number } | { kind: 'text'; text: string } | { kind: 'dismissed' };

export interface PromptResult {
  status: string;
  text: string;
  iterations: number;
  sessionId: string | null;
  error?: { code: string; message: string };
}

export interface ChangePreview {
  path: string;
  created: boolean;
  added: number;
  removed: number;
  lines: string[];
}

export interface ApprovalRequest {
  tool: string;
  category: string;
  summary: string;
  grantLabel?: string;
  preview?: ChangePreview;
  details?: { title: string; lines: string[] };
}

export type ApprovalAnswer = { approved: true; scope: 'once' | 'session' } | { approved: false };

/** The agent events the extension shows; other types are ignored. */
export type AgentEvent =
  | { type: 'turn_start' }
  | { type: 'assistant_delta'; delta: string }
  | { type: 'assistant_message'; text: string; toolCallCount: number }
  | { type: 'tool_call'; callId: string; toolName: string; summary: string }
  | {
      type: 'tool_result';
      callId: string;
      toolName: string;
      ok: boolean;
      summary: string;
      detail: string;
    }
  | { type: 'tool_denied'; callId: string; toolName: string; reason: string }
  | { type: 'file_changed'; callId: string; toolName: string; preview: ChangePreview }
  | { type: 'context_trimmed'; droppedMessages: number }
  | { type: 'error'; code: string; message: string }
  | { type: 'turn_end'; status: string; iterations: number }
  /** Changes asked for during the answer, now in effect (0.10.7+). */
  | {
      type: 'changes_applied';
      model?: string;
      mode?: string;
      server?: string;
      conversationReset: boolean;
    }
  /** Sub-agents of delegate_tasks (feature "subagents"). */
  | { type: 'subagent_start'; callId: string; index: number; total: number; title: string }
  | {
      type: 'subagent_step';
      callId: string;
      index: number;
      iteration: number;
      toolName?: string;
      summary?: string;
    }
  | { type: 'subagent_end'; callId: string; index: number; status: string; iterations: number };

/** Same names and descriptions as the terminal (policy MODE_LABEL / MODE_DESCRIPTION). */
export const MODE_LABELS: Readonly<Record<string, string>> = {
  research: '자료 조사',
  plan: 'Plan',
  manual: '수동',
  'auto-edit': '편집 자동',
  auto: '자동',
};
export const MODE_DESCRIPTIONS: Readonly<Record<string, string>> = {
  research: '웹에서 자료를 찾아 조사 폴더에 문서로 정리(작업 폴더의 다른 파일은 보지 않음)',
  plan: '계획 수립 - 읽기와 문서 작성만(코드 수정·커밋·명령 실행 없음)',
  manual: '파일 변경·커밋·명령 실행마다 승인',
  'auto-edit': '파일 변경은 자동 적용, 커밋·명령 실행은 승인',
  auto: '파일 변경·커밋·명령 실행 모두 자동(관리자가 허용한 범위)',
};

/** Whether commands run without isolation (ADR 0006: always shown). */
export const isUnisolated = (exec: ExecInfo | null): boolean => exec?.level === 'L0';
