// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

export type AlertLevel = 'info' | 'warn' | 'error';

export interface Alert {
  id: number;
  level: AlertLevel;
  text: string;
  at: Date;
}

const MAX_ALERTS = 100;

type Listener = () => void;

/**
 * Things the user should know about that are not part of the conversation
 * (policy notes, failed session saves, masked secrets, errors). The status
 * line shows the unread count; /alerts or a click opens the list.
 * Texts must not contain file contents or secrets: they are shown as-is.
 */
export class AlertCenter {
  private readonly items: Alert[] = [];
  private nextId = 1;
  private readCount = 0;
  private readonly listeners = new Set<Listener>();

  push(level: AlertLevel, text: string): void {
    this.items.push({ id: this.nextId++, level, text, at: new Date() });
    if (this.items.length > MAX_ALERTS) {
      this.items.shift();
      this.readCount = Math.max(0, this.readCount - 1);
    }
    this.emit();
  }

  /** Newest first. */
  list(): readonly Alert[] {
    return [...this.items].reverse();
  }

  get total(): number {
    return this.items.length;
  }

  get unread(): number {
    return this.items.length - this.readCount;
  }

  markAllRead(): void {
    if (this.readCount === this.items.length) return;
    this.readCount = this.items.length;
    this.emit();
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): void {
    for (const listener of this.listeners) listener();
  }
}
