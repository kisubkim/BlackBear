// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { parseMarkdown } from './markdown.js';
import type { Block } from './markdown.js';
import type {
  AgentEvent,
  ApprovalRequest,
  ChangePreview,
  ServerState,
  ShownMessage,
  UserQuestion,
} from './protocol.js';

/**
 * What the chat view shows, built from protocol events in the extension host.
 * The webview only renders snapshots of it, so closing and reopening the view
 * loses nothing.
 */
export type Row =
  | { kind: 'user'; text: string }
  | {
      kind: 'assistant';
      text: string;
      streaming: boolean;
      /** The text read as Markdown (filled in snapshots). */
      blocks?: Block[];
    }
  | {
      kind: 'tool';
      callId: string;
      name: string;
      summary: string;
      /** The tool's own one-line result (e.g. "29자"), empty while it runs. */
      result: string;
      status: 'running' | 'ok' | 'failed' | 'denied';
      detail: string;
    }
  | { kind: 'file'; preview: ChangePreview }
  | { kind: 'error'; text: string }
  | { kind: 'notice'; text: string };

export interface PendingApproval {
  id: string;
  request: ApprovalRequest;
}

export interface PendingQuestion {
  id: string;
  question: UserQuestion;
}

export type Connection = 'stopped' | 'starting' | 'ready' | 'failed';

export interface Snapshot {
  connection: Connection;
  /** Why the connection failed or stopped (shown in the view). */
  problem: string | null;
  state: ServerState | null;
  busy: boolean;
  rows: Row[];
  approvals: PendingApproval[];
  questions: PendingQuestion[];
}

/** Same wording as the terminal (policy APPROVAL_DENY_TEXT / TOOL_REASON_TEXT). */
const DENIED_TEXT: Readonly<Record<string, string>> = {
  unknown_tool: '알 수 없는 도구',
  approval_policy: '정책이 이 종류의 도구 실행을 금지합니다',
  approval_user: '사용자가 승인하지 않았습니다',
  approval_non_interactive: '승인이 필요하지만 비대화형 실행이라 거부했습니다',
  web_off: '웹 검색이 꺼져 있습니다',
  ask_unavailable: '이 실행에서는 사용자에게 물을 수 없습니다',
  shell_disabled: '관리자 정책이 명령 실행을 허용하지 않습니다(execution.shell)',
  isolation_unavailable: '이 PC에서 쓸 수 있는 실행 위치(격리)가 없습니다',
  web_disabled: '관리자 정책에 웹 검색 서버가 없습니다(web.search)',
  untrusted_disabled: '신뢰되지 않은 도구 실행은 비활성화되어 있습니다',
  not_allowlisted: '관리자 정책이 허용하지 않은 도구입니다',
  model_not_permitted: '이 모델의 보안 프로필이 허용하지 않은 도구입니다',
  mode_not_permitted: '현재 모드에서 허용되지 않는 도구입니다',
};

const TURN_END_TEXT: Readonly<Record<string, string>> = {
  cancelled: '응답을 취소했습니다.',
  timeout: '시간이 초과되어 응답을 멈췄습니다.',
  max_iterations: '모델 호출 한도에 도달해 응답을 멈췄습니다.',
  stuck: '진전이 없어(같은 동작 반복 또는 연속 실패) 응답을 멈췄습니다.',
};

/** How a sub-agent of delegate_tasks ended (same words as the terminal). */
const SUBAGENT_STATUS_TEXT: Readonly<Record<string, string>> = {
  completed: '완료',
  cancelled: '취소',
  timeout: '시간 초과',
  max_iterations: '호출 한도',
  stuck: '진전 없음',
  error: '오류',
};

/** Longest tool result preview kept for the view. */
const DETAIL_LIMIT = 4000;

/** Mode names for notices. */
const MODE_TEXT: Readonly<Record<string, string>> = {
  research: '자료 조사',
  plan: 'Plan',
  manual: '수동',
  'auto-edit': '편집 자동',
  auto: '자동',
};

export class ChatModel {
  connection: Connection = 'stopped';
  problem: string | null = null;
  state: ServerState | null = null;
  busy = false;
  private rows: Row[] = [];
  private readonly approvals = new Map<string, ApprovalRequest>();
  private readonly questions = new Map<string, UserQuestion>();

  addUser(text: string): void {
    this.rows.push({ kind: 'user', text });
  }

  addError(text: string): void {
    this.rows.push({ kind: 'error', text });
  }

  addNotice(text: string): void {
    this.rows.push({ kind: 'notice', text });
  }

  clear(): void {
    this.rows = [];
    this.approvals.clear();
    this.questions.clear();
  }

  /** Shows a saved conversation (user and assistant text). */
  load(messages: readonly ShownMessage[]): void {
    for (const m of messages) {
      if (m.role === 'user') this.rows.push({ kind: 'user', text: m.text });
      else this.rows.push({ kind: 'assistant', text: m.text, streaming: false });
    }
  }

  openQuestion(id: string, question: UserQuestion): void {
    this.questions.set(id, question);
  }

  closeQuestion(id: string): void {
    this.questions.delete(id);
  }

  question(id: string): UserQuestion | undefined {
    return this.questions.get(id);
  }

  /** The change shown in a row (file rows) or an open approval, for the diff editor. */
  rowPreview(index: number): ChangePreview | undefined {
    const row = this.rows[index];
    return row?.kind === 'file' ? row.preview : undefined;
  }

  approvalPreview(id: string): ChangePreview | undefined {
    return this.approvals.get(id)?.preview;
  }

  openApproval(id: string, request: ApprovalRequest): void {
    this.approvals.set(id, request);
  }

  closeApproval(id: string): void {
    this.approvals.delete(id);
  }

  hasApproval(id: string): boolean {
    return this.approvals.has(id);
  }

  /** Applies one `event` notification. */
  apply(event: AgentEvent): void {
    switch (event.type) {
      case 'turn_start':
        this.busy = true;
        return;
      case 'assistant_delta': {
        const last = this.rows.at(-1);
        if (last?.kind === 'assistant' && last.streaming) last.text += event.delta;
        else this.rows.push({ kind: 'assistant', text: event.delta, streaming: true });
        return;
      }
      case 'assistant_message': {
        const last = this.rows.at(-1);
        if (last?.kind === 'assistant' && last.streaming) {
          last.text = event.text;
          last.streaming = false;
        } else if (event.text.trim() !== '') {
          this.rows.push({ kind: 'assistant', text: event.text, streaming: false });
        }
        return;
      }
      case 'tool_call':
        this.rows.push({
          kind: 'tool',
          callId: event.callId,
          name: event.toolName,
          summary: event.summary,
          result: '',
          status: 'running',
          detail: '',
        });
        return;
      case 'tool_result': {
        const row = this.tool(event.callId);
        if (!row) return;
        row.status = event.ok ? 'ok' : 'failed';
        row.result = event.summary;
        row.detail = event.detail.slice(0, DETAIL_LIMIT);
        return;
      }
      case 'tool_denied': {
        const row = this.tool(event.callId);
        if (!row) return;
        row.status = 'denied';
        row.detail = DENIED_TEXT[event.reason] ?? `거부됨 (${event.reason})`;
        return;
      }
      case 'file_changed':
        this.rows.push({ kind: 'file', preview: event.preview });
        return;
      // Sub-agents show as tool rows of their own under the delegate_tasks row.
      case 'subagent_start':
        this.rows.push({
          kind: 'tool',
          callId: `${event.callId}:${event.index}`,
          name: `하위 작업 ${event.index + 1}/${event.total}`,
          summary: event.title,
          result: '',
          status: 'running',
          detail: '',
        });
        return;
      case 'subagent_step': {
        const row = this.tool(`${event.callId}:${event.index}`);
        if (!row) return;
        row.result = `호출 ${event.iteration}${event.toolName ? ` · ${event.toolName}${event.summary ? ` ${event.summary}` : ''}` : ''}`;
        return;
      }
      case 'subagent_end': {
        const row = this.tool(`${event.callId}:${event.index}`);
        if (!row) return;
        row.status = event.status === 'completed' ? 'ok' : 'failed';
        row.result = `${SUBAGENT_STATUS_TEXT[event.status] ?? event.status} · 호출 ${event.iterations}`;
        return;
      }
      case 'context_trimmed':
        this.addNotice(`오래된 메시지 ${event.droppedMessages}개를 이번 요청에서 뺐습니다.`);
        return;
      case 'error':
        this.addError(`${event.message} (${event.code})`);
        return;
      case 'changes_applied': {
        if (this.state) {
          this.state = {
            ...this.state,
            ...(event.model !== undefined ? { model: event.model } : {}),
            ...(event.mode !== undefined ? { mode: event.mode } : {}),
            pending: {},
          };
        }
        const parts = [
          event.model !== undefined ? `모델 ${event.model}` : '',
          event.mode !== undefined ? `${MODE_TEXT[event.mode] ?? event.mode} 모드` : '',
        ].filter((t) => t !== '');
        if (event.conversationReset) this.clear();
        this.addNotice(
          `응답이 끝나 바꿨습니다: ${parts.join(' · ')}${event.conversationReset ? '. 새 대화로 시작합니다.' : ''}`,
        );
        return;
      }
      case 'turn_end': {
        this.busy = false;
        for (const row of this.rows) if (row.kind === 'assistant') row.streaming = false;
        const text = TURN_END_TEXT[event.status];
        if (text) this.addNotice(text);
        return;
      }
    }
  }

  snapshot(): Snapshot {
    return {
      connection: this.connection,
      problem: this.problem,
      state: this.state,
      busy: this.busy,
      rows: this.rows.map((r) =>
        r.kind === 'assistant' ? { ...r, blocks: parseMarkdown(r.text) } : { ...r },
      ),
      approvals: [...this.approvals].map(([id, request]) => ({ id, request })),
      questions: [...this.questions].map(([id, question]) => ({ id, question })),
    };
  }

  private tool(callId: string): Extract<Row, { kind: 'tool' }> | undefined {
    for (let i = this.rows.length - 1; i >= 0; i--) {
      const row = this.rows[i];
      if (row?.kind === 'tool' && row.callId === callId) return row;
    }
    return undefined;
  }
}
