// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import type { ApprovalAnswer, ApprovalPort, ApprovalRequest } from '@blackbear/policy';

export interface PendingApproval {
  request: ApprovalRequest;
  answer(answer: ApprovalAnswer): void;
}

type Listener = (pending: PendingApproval | null) => void;

/**
 * Approval port for the TUI: the agent's question waits here until the App
 * answers it from the approval list. Cancelling the turn (signal) refuses it.
 */
export class PromptApprovals implements ApprovalPort {
  readonly interactive = true;
  private pending: PendingApproval | null = null;
  private readonly listeners = new Set<Listener>();

  get current(): PendingApproval | null {
    return this.pending;
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    listener(this.pending);
    return () => {
      this.listeners.delete(listener);
    };
  }

  request(request: ApprovalRequest, signal: AbortSignal): Promise<ApprovalAnswer> {
    if (signal.aborted) return Promise.resolve({ approved: false });
    return new Promise((resolve) => {
      const settle = (answer: ApprovalAnswer): void => {
        if (this.pending !== entry) return;
        signal.removeEventListener('abort', onAbort);
        this.set(null);
        resolve(answer);
      };
      const onAbort = (): void => settle({ approved: false });
      const entry: PendingApproval = { request, answer: settle };
      signal.addEventListener('abort', onAbort, { once: true });
      // One question at a time: the agent runs tool calls one after another.
      this.pending?.answer({ approved: false });
      this.set(entry);
    });
  }

  private set(pending: PendingApproval | null): void {
    this.pending = pending;
    for (const listener of this.listeners) listener(pending);
  }
}

export interface ApprovalChoice {
  label: string;
  answer: ApprovalAnswer;
  /** Single-key shortcut shown next to the label. */
  key: string;
}

export function approvalChoices(request: ApprovalRequest): ApprovalChoice[] {
  // Every command is its own question (ADR 0006): no "for this session".
  if (request.category === 'execute') {
    return [
      { key: '1', label: '이번 명령 실행', answer: { approved: true, scope: 'once' } },
      { key: '3', label: '거부 (Esc)', answer: { approved: false } },
    ];
  }
  return [
    {
      key: '1',
      label: request.preview ? '이번 변경 적용' : '이번만 허용',
      answer: { approved: true, scope: 'once' },
    },
    {
      key: '2',
      label: `이 세션 동안 ${request.grantLabel ?? request.tool} 허용`,
      answer: { approved: true, scope: 'session' },
    },
    { key: '3', label: '거부 (Esc)', answer: { approved: false } },
  ];
}
