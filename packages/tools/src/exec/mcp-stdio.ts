// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { spawn } from 'node:child_process';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { McpStdioSpec } from '@blackbear/policy';
import { McpError } from '../mcp-transport.js';
import type { JsonRpcResponse, McpTransport } from '../mcp-transport.js';

/**
 * A local MCP server (stdio, ADR 0037): the admin's command, started only
 * when its files still have the hashes in the policy, with a small set of
 * environment variables, never through a shell. It is not isolated: it runs
 * as the person, like any program the admin installs. Messages are JSON, one
 * per line, on stdin and stdout; stderr is drained and dropped.
 */

const MAX_LINE = 4 * 1024 * 1024;

/** Variables a program needs to start at all; everything else stays out. */
const BASE_ENV = [
  'PATH',
  'PATHEXT',
  'SystemRoot',
  'SystemDrive',
  'windir',
  'ComSpec',
  'TEMP',
  'TMP',
  'TMPDIR',
  'USERPROFILE',
  'HOME',
  'HOMEDRIVE',
  'HOMEPATH',
  'APPDATA',
  'LOCALAPPDATA',
  'ProgramData',
  'ProgramFiles',
  'ProgramFiles(x86)',
  'USERNAME',
  'USER',
  'LANG',
  'LC_ALL',
  // Company networks: proxies and certificates must keep working.
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'NO_PROXY',
  'http_proxy',
  'https_proxy',
  'no_proxy',
  'NODE_EXTRA_CA_CERTS',
  'SSL_CERT_FILE',
];

/** The process environment: the base list, the policy's values and the PC variables it names. */
export function mcpProcessEnv(
  spec: McpStdioSpec,
  env: Readonly<Record<string, string | undefined>>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of BASE_ENV) {
    const v = env[name];
    if (v !== undefined) out[name] = v;
  }
  Object.assign(out, spec.env);
  for (const [child, from] of Object.entries(spec.envFrom)) {
    const v = env[from];
    if (v !== undefined) out[child] = v;
  }
  return out;
}

/** Throws unless every listed file has its SHA-256 from the policy. */
export async function checkMcpFiles(spec: McpStdioSpec): Promise<void> {
  for (const f of spec.files) {
    let data: Buffer;
    try {
      data = await readFile(f.path);
    } catch {
      throw new McpError(`파일이 없습니다: ${f.path}`);
    }
    if (createHash('sha256').update(data).digest('hex') !== f.sha256) {
      throw new McpError(`파일이 정책의 해시와 다릅니다(바뀌었거나 다른 버전): ${f.path}`);
    }
  }
}

export interface StdioDeps {
  env?: Readonly<Record<string, string | undefined>>;
  /** Test hook: starts the process. */
  spawnImpl?: typeof spawn;
}

export class StdioTransport implements McpTransport {
  readonly restartable = false;
  private child: ChildProcessWithoutNullStreams | null = null;
  private starting: Promise<ChildProcessWithoutNullStreams> | null = null;
  private readonly pending = new Map<
    number,
    { resolve: (r: JsonRpcResponse) => void; reject: (e: Error) => void }
  >();
  private buffer = '';
  private exitReason: string | null = null;

  constructor(
    private readonly spec: McpStdioSpec,
    private readonly timeoutMs: number,
    private readonly deps: StdioDeps = {},
  ) {}

  private fail(reason: string): void {
    this.exitReason = reason;
    for (const p of this.pending.values()) p.reject(new McpError(reason));
    this.pending.clear();
    this.child = null;
    this.starting = null;
  }

  private onData(chunk: Buffer): void {
    this.buffer += chunk.toString('utf8');
    if (this.buffer.length > MAX_LINE && !this.buffer.includes('\n')) {
      this.child?.kill();
      this.fail('서버가 너무 긴 줄을 보냈습니다');
      return;
    }
    let nl: number;
    while ((nl = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, nl).trim();
      this.buffer = this.buffer.slice(nl + 1);
      if (line === '') continue;
      let msg: unknown;
      try {
        msg = JSON.parse(line) as unknown;
      } catch {
        continue; // A server's stray output line is not ours to read.
      }
      this.onMessage(msg);
    }
  }

  private onMessage(msg: unknown): void {
    if (typeof msg !== 'object' || msg === null) return;
    const m = msg as JsonRpcResponse & { method?: unknown };
    // A request from the server (ping, sampling...): answered, never acted on.
    if (typeof m.method === 'string' && m.id !== undefined && m.id !== null) {
      const reply =
        m.method === 'ping'
          ? { jsonrpc: '2.0', id: m.id, result: {} }
          : { jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'not supported' } };
      this.child?.stdin.write(`${JSON.stringify(reply)}\n`);
      return;
    }
    if (typeof m.id === 'number') {
      const p = this.pending.get(m.id);
      if (p) {
        this.pending.delete(m.id);
        p.resolve(m);
      }
    }
  }

  private async start(): Promise<ChildProcessWithoutNullStreams> {
    await checkMcpFiles(this.spec);
    const spawnImpl = this.deps.spawnImpl ?? spawn;
    const child = spawnImpl(this.spec.command, [...this.spec.args], {
      cwd: this.spec.cwd ?? dirname(this.spec.command),
      env: mcpProcessEnv(this.spec, this.deps.env ?? process.env),
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      shell: false,
    }) as ChildProcessWithoutNullStreams;
    this.exitReason = null;
    this.buffer = '';
    child.stdout.on('data', (c: Buffer) => this.onData(c));
    // Drained so a chatty server never blocks; not kept (it may print anything).
    child.stderr.on('data', () => undefined);
    child.stdin.on('error', () => undefined);
    child.on('error', () => this.fail('서버를 시작하지 못했습니다'));
    child.on('exit', (code) =>
      this.fail(`서버 프로세스가 끝났습니다(종료 코드 ${code === null ? '-' : String(code)})`),
    );
    return child;
  }

  private async process(): Promise<ChildProcessWithoutNullStreams> {
    if (this.child) return this.child;
    this.starting ??= this.start().then(
      (c) => {
        this.child = c;
        return c;
      },
      (error: unknown) => {
        this.starting = null;
        throw error;
      },
    );
    return this.starting;
  }

  async request(
    message: Record<string, unknown> & { id: number },
    signal: AbortSignal,
  ): Promise<JsonRpcResponse> {
    const child = await this.process();
    return new Promise<JsonRpcResponse>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(message.id);
        reject(new McpError('시간 안에 답하지 않았습니다'));
      }, this.timeoutMs);
      const onAbort = () => {
        clearTimeout(timer);
        this.pending.delete(message.id);
        reject(signal.reason instanceof Error ? signal.reason : new Error('aborted'));
      };
      if (signal.aborted) return onAbort();
      signal.addEventListener('abort', onAbort, { once: true });
      this.pending.set(message.id, {
        resolve: (r) => {
          clearTimeout(timer);
          signal.removeEventListener('abort', onAbort);
          resolve(r);
        },
        reject: (e) => {
          clearTimeout(timer);
          signal.removeEventListener('abort', onAbort);
          reject(e);
        },
      });
      child.stdin.write(`${JSON.stringify(message)}\n`);
    });
  }

  async notify(message: Record<string, unknown>): Promise<void> {
    const child = await this.process();
    child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  initialized(): void {}

  reset(): void {}

  /** Why the process stopped, or null while it runs (or never started). */
  get stopped(): string | null {
    return this.exitReason;
  }

  close(): void {
    const child = this.child;
    this.child = null;
    this.starting = null;
    if (child && child.exitCode === null) {
      child.stdin.end();
      child.kill();
    }
  }
}
