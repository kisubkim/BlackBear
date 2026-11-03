// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

/**
 * Client side of the editor protocol (docs/EDITOR_PROTOCOL.md): JSON-RPC 2.0,
 * one message per line. Knows nothing about VS Code so it can be tested alone.
 */

export interface RpcErrorBody {
  code: number;
  message: string;
  data?: { code?: string; hint?: string };
}

/** A failed request: the server's JSON-RPC error, or the connection closing first. */
export class RpcRequestError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly data?: RpcErrorBody['data'],
  ) {
    super(message);
    this.name = 'RpcRequestError';
  }
}

/** Code used locally when the server goes away before answering. */
export const CONNECTION_CLOSED = -1;

type Id = string | number;
export type IncomingRequestHandler = (
  method: string,
  params: unknown,
  id: string | number,
) => Promise<unknown>;
export type NotificationHandler = (method: string, params: unknown) => void;

export class RpcConnection {
  private nextId = 1;
  private closed = false;
  private readonly pending = new Map<
    Id,
    { resolve: (v: unknown) => void; reject: (e: Error) => void }
  >();

  constructor(
    private readonly writeLine: (line: string) => void,
    private readonly onNotification: NotificationHandler,
    private readonly onRequest: IncomingRequestHandler,
  ) {}

  request(method: string, params?: object): Promise<unknown> {
    if (this.closed) {
      return Promise.reject(new RpcRequestError(CONNECTION_CLOSED, '흑곰이 종료되었습니다.'));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.send({ jsonrpc: '2.0', id, method, ...(params ? { params } : {}) });
    });
  }

  notify(method: string, params?: object): void {
    if (!this.closed) this.send({ jsonrpc: '2.0', method, ...(params ? { params } : {}) });
  }

  /** Feeds one line received from the server. Lines that are not JSON are ignored. */
  receive(line: string): void {
    if (line.trim() === '') return;
    let message: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(line);
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return;
      message = parsed as Record<string, unknown>;
    } catch {
      return;
    }
    const id = message['id'];
    const method = message['method'];
    const hasId = typeof id === 'string' || typeof id === 'number';
    if (typeof method === 'string') {
      if (hasId) this.answer(id, method, message['params']);
      else this.onNotification(method, message['params']);
      return;
    }
    if (!hasId) return;
    const waiter = this.pending.get(id);
    if (!waiter) return;
    this.pending.delete(id);
    const error = message['error'] as RpcErrorBody | undefined;
    if (error && typeof error === 'object') {
      waiter.reject(
        new RpcRequestError(Number(error.code), String(error.message ?? ''), error.data),
      );
    } else {
      waiter.resolve(message['result']);
    }
  }

  /** The server is gone: every open request fails. */
  close(): void {
    this.closed = true;
    for (const waiter of this.pending.values()) {
      waiter.reject(new RpcRequestError(CONNECTION_CLOSED, '흑곰이 종료되었습니다.'));
    }
    this.pending.clear();
  }

  private answer(id: Id, method: string, params: unknown): void {
    this.onRequest(method, params, id).then(
      (result) => this.send({ jsonrpc: '2.0', id, result }),
      (err: unknown) =>
        this.send({
          jsonrpc: '2.0',
          id,
          error: { code: -32603, message: err instanceof Error ? err.message : String(err) },
        }),
    );
  }

  private send(message: object): void {
    if (!this.closed) this.writeLine(`${JSON.stringify(message)}\n`);
  }
}
