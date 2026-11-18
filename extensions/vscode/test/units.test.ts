// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ChatModel } from '../src/chat.js';
import { locateBlackbear, serveArgs } from '../src/locate.js';
import { isUnisolated } from '../src/protocol.js';
import { CONNECTION_CLOSED, RpcConnection, RpcRequestError } from '../src/rpc.js';

const extensionRoot = fileURLToPath(new URL('..', import.meta.url));
const repoRoot = join(extensionRoot, '..', '..');

describe('RpcConnection', () => {
  function setup(onRequest = (_m: string, _p: unknown) => Promise.resolve<unknown>({ ok: 1 })) {
    const sent: Record<string, unknown>[] = [];
    const notes: [string, unknown][] = [];
    const rpc = new RpcConnection(
      (line) => {
        expect(line.endsWith('\n')).toBe(true);
        sent.push(JSON.parse(line) as Record<string, unknown>);
      },
      (method, params) => notes.push([method, params]),
      onRequest,
    );
    return { rpc, sent, notes };
  }

  it('matches responses to requests and turns errors into RpcRequestError', async () => {
    const { rpc, sent } = setup();
    const a = rpc.request('status');
    const b = rpc.request('prompt', { text: 'x' });
    expect(sent).toEqual([
      { jsonrpc: '2.0', id: 1, method: 'status' },
      { jsonrpc: '2.0', id: 2, method: 'prompt', params: { text: 'x' } },
    ]);
    rpc.receive(
      JSON.stringify({ jsonrpc: '2.0', id: 2, error: { code: -32002, message: 'busy' } }),
    );
    rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { mode: 'manual' } }));
    await expect(a).resolves.toEqual({ mode: 'manual' });
    await expect(b).rejects.toMatchObject({ code: -32002, message: 'busy' });
  });

  it('passes notifications on and ignores lines that are not messages', () => {
    const { rpc, notes } = setup();
    rpc.receive('not json');
    rpc.receive('[1,2]');
    rpc.receive('');
    rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: 77, result: {} })); // nobody asked
    rpc.receive(
      JSON.stringify({ jsonrpc: '2.0', method: 'event', params: { type: 'turn_start' } }),
    );
    expect(notes).toEqual([['event', { type: 'turn_start' }]]);
  });

  it('answers server requests with the handler result or an error', async () => {
    const { rpc, sent } = setup((method) =>
      method === 'approval'
        ? Promise.resolve({ approved: false })
        : Promise.reject(new Error('no')),
    );
    rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: 'bb-1', method: 'approval', params: {} }));
    rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: 'bb-2', method: 'other' }));
    await new Promise((r) => setTimeout(r, 0));
    expect(sent).toContainEqual({ jsonrpc: '2.0', id: 'bb-1', result: { approved: false } });
    expect(sent).toContainEqual({
      jsonrpc: '2.0',
      id: 'bb-2',
      error: { code: -32603, message: 'no' },
    });
  });

  it('fails open and later requests once closed', async () => {
    const { rpc, sent } = setup();
    const open = rpc.request('prompt', { text: 'x' });
    rpc.close();
    await expect(open).rejects.toBeInstanceOf(RpcRequestError);
    await expect(rpc.request('status')).rejects.toMatchObject({ code: CONNECTION_CLOSED });
    rpc.notify('cancel');
    expect(sent).toHaveLength(1);
  });
});

describe('locateBlackbear', () => {
  const files = (...paths: string[]) => {
    const set = new Set(paths);
    return (p: string) => set.has(p);
  };

  it('runs the bundled Node.js next to blackbear.cmd on Windows (no shell)', () => {
    const found = locateBlackbear({
      configured: '',
      pathEnv: 'C:\\Windows;"C:\\Program Files\\Blackbear"',
      platform: 'win32',
      exists: files(
        'C:\\Program Files\\Blackbear\\blackbear.cmd',
        'C:\\Program Files\\Blackbear\\node\\node.exe',
        'C:\\Program Files\\Blackbear\\blackbear.mjs',
      ),
    });
    expect(found).toEqual({
      ok: true,
      from: 'C:\\Program Files\\Blackbear\\blackbear.cmd',
      launch: {
        command: 'C:\\Program Files\\Blackbear\\node\\node.exe',
        args: ['C:\\Program Files\\Blackbear\\blackbear.mjs'],
      },
    });
  });

  it('skips relative PATH entries so a workspace cannot supply the executable', () => {
    const found = locateBlackbear({
      configured: '',
      pathEnv: '.;bin;',
      platform: 'win32',
      exists: () => true,
    });
    expect(found.ok).toBe(false);
  });

  it('rejects a configured path that is relative or missing', () => {
    for (const configured of ['blackbear.cmd', 'C:\\nope\\blackbear.cmd']) {
      const found = locateBlackbear({
        configured,
        pathEnv: '',
        platform: 'win32',
        exists: files('blackbear.cmd'),
      });
      expect(found).toMatchObject({ ok: false });
    }
  });

  it('refuses a Windows install without its Node.js runtime', () => {
    const found = locateBlackbear({
      configured: 'D:\\bb\\blackbear.cmd',
      pathEnv: '',
      platform: 'win32',
      exists: files('D:\\bb\\blackbear.cmd'),
    });
    expect(found).toMatchObject({ ok: false });
  });

  it('runs the launcher directly on Linux', () => {
    const found = locateBlackbear({
      configured: '',
      pathEnv: '/usr/bin:/home/u/.local/bin',
      platform: 'linux',
      exists: files('/home/u/.local/bin/blackbear'),
    });
    expect(found).toMatchObject({ ok: true, launch: { command: '/home/u/.local/bin/blackbear' } });
  });

  it('adds serve --stdio and the config file', () => {
    expect(serveArgs({ command: 'n', args: ['b.mjs'] }, ' C:\\c.json ')).toEqual([
      'b.mjs',
      'serve',
      '--stdio',
      '-c',
      'C:\\c.json',
    ]);
    expect(serveArgs({ command: 'n', args: [] }, '')).toEqual(['serve', '--stdio']);
  });
});

describe('ChatModel', () => {
  it('builds rows from streamed events', () => {
    const m = new ChatModel();
    m.addUser('질문');
    m.apply({ type: 'turn_start' });
    expect(m.busy).toBe(true);
    m.apply({ type: 'assistant_delta', delta: '읽어 ' });
    m.apply({ type: 'assistant_delta', delta: '볼게요' });
    m.apply({ type: 'assistant_message', text: '읽어 볼게요', toolCallCount: 1 });
    m.apply({ type: 'tool_call', callId: 'c1', toolName: 'read_file', summary: 'a.ts' });
    m.apply({
      type: 'tool_result',
      callId: 'c1',
      toolName: 'read_file',
      ok: true,
      summary: 'a.ts (3줄)',
      detail: 'x'.repeat(5000),
    });
    m.apply({ type: 'tool_call', callId: 'c2', toolName: 'run_command', summary: 'ls' });
    m.apply({
      type: 'tool_denied',
      callId: 'c2',
      toolName: 'run_command',
      reason: 'approval_user',
    });
    m.apply({ type: 'turn_end', status: 'cancelled', iterations: 2 });
    const rows = m.snapshot().rows;
    expect(rows.map((r) => r.kind)).toEqual(['user', 'assistant', 'tool', 'tool', 'notice']);
    expect(rows[1]).toMatchObject({ kind: 'assistant', text: '읽어 볼게요', streaming: false });
    // Snapshots carry the answer read as Markdown.
    expect(rows[1]).toHaveProperty('blocks', [{ t: 'p', c: [{ t: 'text', s: '읽어 볼게요' }] }]);
    expect(rows[2]).toMatchObject({ status: 'ok', summary: 'a.ts', result: 'a.ts (3줄)' });
    expect((rows[2] as { detail: string }).detail).toHaveLength(4000);
    expect(rows[3]).toMatchObject({ status: 'denied', detail: '사용자가 승인하지 않았습니다' });
    expect(rows[4]).toEqual({ kind: 'notice', text: '응답을 취소했습니다.' });
    expect(m.busy).toBe(false);
  });

  it('shows each sub-agent of delegate_tasks as a row that follows its progress', () => {
    const m = new ChatModel();
    m.apply({ type: 'subagent_start', callId: 'c9', index: 0, total: 2, title: '모듈 조사' });
    m.apply({
      type: 'subagent_step',
      callId: 'c9',
      index: 0,
      iteration: 2,
      toolName: 'read_file',
      summary: 'a.ts',
    });
    expect(m.snapshot().rows[0]).toMatchObject({
      kind: 'tool',
      name: '하위 작업 1/2',
      summary: '모듈 조사',
      status: 'running',
      result: '호출 2 · read_file a.ts',
    });
    m.apply({
      type: 'subagent_end',
      callId: 'c9',
      index: 0,
      status: 'max_iterations',
      iterations: 5,
    });
    expect(m.snapshot().rows[0]).toMatchObject({ status: 'failed', result: '호출 한도 · 호출 5' });
  });

  it('keeps open approvals until they are closed, and clears them on a new conversation', () => {
    const m = new ChatModel();
    m.openApproval('bb-1', { tool: 'create_file', category: 'write', summary: 'a.txt' });
    expect(m.snapshot().approvals).toEqual([
      { id: 'bb-1', request: { tool: 'create_file', category: 'write', summary: 'a.txt' } },
    ]);
    m.closeApproval('bb-1');
    expect(m.hasApproval('bb-1')).toBe(false);
    m.openApproval('bb-2', { tool: 'x', category: 'write', summary: '' });
    m.clear();
    expect(m.snapshot()).toMatchObject({ rows: [], approvals: [] });
  });

  it('marks L0 as unisolated', () => {
    expect(isUnisolated({ label: '격리 없음', level: 'L0' })).toBe(true);
    expect(isUnisolated({ label: 'AppContainer', level: 'L2' })).toBe(false);
    expect(isUnisolated(null)).toBe(false);
  });
});

describe('extension manifest', () => {
  const manifest = JSON.parse(readFileSync(join(extensionRoot, 'package.json'), 'utf8')) as {
    version: string;
    capabilities: { untrustedWorkspaces: { supported: boolean } };
    contributes: { configuration: { properties: Record<string, { scope: string }> } };
  };

  it('has the same version as the CLI (released together)', () => {
    const cli = JSON.parse(
      readFileSync(join(repoRoot, 'packages', 'cli', 'package.json'), 'utf8'),
    ) as { version: string };
    expect(manifest.version).toBe(cli.version);
  });

  it('runs only in trusted workspaces and keeps its settings out of workspace files', () => {
    expect(manifest.capabilities.untrustedWorkspaces.supported).toBe(false);
    for (const [name, prop] of Object.entries(manifest.contributes.configuration.properties)) {
      expect(`${name}:${prop.scope}`).toBe(`${name}:machine`);
    }
  });

  it('does not import Blackbear packages: it only speaks the protocol', () => {
    const src = join(extensionRoot, 'src');
    for (const file of readdirSync(src)) {
      expect(readFileSync(join(src, file), 'utf8')).not.toMatch(/from '@blackbear\//);
    }
  });
});
