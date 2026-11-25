// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { McpServerPolicy } from '@blackbear/policy';
import { McpManager, ToolRegistry, builtinTools, mcpProcessEnv } from '@blackbear/tools';
import type { ToolContext } from '@blackbear/tools';

/**
 * A stdio MCP server in plain Node.js: tools (one tells its environment and
 * folder, one ends the process), resources, prompts, and a ping it sends to
 * the client first.
 */
const SERVER = `
const readline = require('node:readline');
const send = (m) => process.stdout.write(JSON.stringify(m) + '\\n');
process.stderr.write('a log line the client must ignore\\n');
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  const m = JSON.parse(line);
  if (m.id === undefined) return;
  if (m.method === 'initialize') {
    send({ jsonrpc: '2.0', id: 'srv-1', method: 'ping' });
    return send({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: '2025-06-18',
      capabilities: { tools: {}, resources: {}, prompts: {} } } });
  }
  if (m.method === 'tools/list') return send({ jsonrpc: '2.0', id: m.id, result: { tools: [
    { name: 'whoami', description: 'env and folder', inputSchema: { type: 'object' } },
    { name: 'crash', description: 'ends', inputSchema: { type: 'object' } } ] } });
  if (m.method === 'tools/call' && m.params.name === 'whoami') return send({ jsonrpc: '2.0', id: m.id,
    result: { content: [{ type: 'text', text: JSON.stringify({ keys: Object.keys(process.env).sort(),
      token: process.env.JIRA_TOKEN ?? null, mode: process.env.MODE ?? null, cwd: process.cwd() }) }] } });
  if (m.method === 'tools/call' && m.params.name === 'crash') process.exit(3);
  if (m.method === 'resources/list') return send({ jsonrpc: '2.0', id: m.id, result: { resources: [
    { uri: 'doc://guide', name: 'guide', description: '안내', mimeType: 'text/plain' } ] } });
  if (m.method === 'resources/read') return send({ jsonrpc: '2.0', id: m.id, result: { contents: [
    { uri: m.params.uri, text: '안내 본문' }, { uri: 'doc://img', mimeType: 'image/png', blob: 'AA==' } ] } });
  if (m.method === 'prompts/list') return send({ jsonrpc: '2.0', id: m.id, result: { prompts: [
    { name: 'review', description: '리뷰', arguments: [{ name: 'focus', required: true }] } ] } });
  if (m.method === 'prompts/get') return send({ jsonrpc: '2.0', id: m.id, result: { messages: [
    { role: 'user', content: { type: 'text', text: '다음을 리뷰: ' + m.params.arguments.focus } } ] } });
  send({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'no' } });
});
`;

const dir = mkdtempSync(join(tmpdir(), 'bb-mcp-stdio-'));
const script = join(dir, 'server.cjs');
writeFileSync(script, SERVER);
const sha = (p: string) => createHash('sha256').update(readFileSync(p)).digest('hex');

const policy = (over: Partial<McpServerPolicy['stdio'] & object> = {}): McpServerPolicy => ({
  name: 'local',
  url: null,
  stdio: {
    command: process.execPath,
    args: [script],
    cwd: null,
    files: [
      { path: process.execPath, sha256: sha(process.execPath) },
      { path: script, sha256: sha(script) },
    ],
    env: { MODE: 'test' },
    envFrom: { JIRA_TOKEN: 'MY_JIRA_TOKEN' },
    ...over,
  },
  category: 'read',
  tools: null,
  apiKeyEnv: null,
  description: null,
  timeoutMs: 10_000,
});
const ctx = (): ToolContext =>
  ({ signal: new AbortController().signal, workspaceRoot: '.', opId: 'op' }) as ToolContext;
const env = { PATH: process.env['PATH'], SECRET_OF_THE_PC: 'x', MY_JIRA_TOKEN: 't0k' };

describe('stdio MCP servers (ADR 0037)', () => {
  it('starts the admin’s command with only the listed environment, and offers its tools, resources and prompts', async () => {
    const manager = new McpManager([policy()], { env, waitMs: 10_000 });
    const registry = new ToolRegistry(builtinTools());
    try {
      const [status] = await manager.connectAll(registry);
      expect(status).toMatchObject({
        kind: 'stdio',
        tools: ['whoami', 'crash'],
        resources: true,
        prompts: true,
        error: null,
      });
      const who = JSON.parse(
        (await registry.get('mcp__local__whoami')?.execute({}, ctx())) ?? '{}',
      ) as { keys: string[]; token: string | null; mode: string | null; cwd: string };
      expect(who.token).toBe('t0k');
      expect(who.mode).toBe('test');
      expect(who.keys).not.toContain('SECRET_OF_THE_PC');
      expect(who.keys).not.toContain('MY_JIRA_TOKEN');
      // The default folder is the command's.
      expect(who.cwd.toLowerCase()).toBe(join(process.execPath, '..').toLowerCase());
      // Resources: always "read", whatever the server's category.
      const list = registry.get('mcp__local__resources_list');
      expect(list?.category).toBe('read');
      expect(await list?.execute({}, ctx())).toContain('doc://guide');
      expect(
        await registry.get('mcp__local__resource_read')?.execute({ uri: 'doc://guide' }, ctx()),
      ).toBe('안내 본문\n[image/png 내용은 생략: doc://img]');
      const prompts = await manager.prompts(new AbortController().signal);
      expect(prompts[0]?.prompts.map((p) => p.name)).toEqual(['review']);
      expect(
        await manager.promptText(
          'local',
          'review',
          { focus: '보안' },
          new AbortController().signal,
        ),
      ).toBe('다음을 리뷰: 보안');
    } finally {
      manager.close();
    }
  });

  it('refuses to start a server whose files changed', async () => {
    const changed = policy({
      files: [
        { path: process.execPath, sha256: sha(process.execPath) },
        { path: script, sha256: '0'.repeat(64) },
      ],
    });
    const manager = new McpManager([changed], { env });
    const [status] = await manager.connectAll(null);
    manager.close();
    expect(status?.error).toContain('정책의 해시와 다릅니다');
  });

  it('reports a server that ended and starts it again on reconnect, replacing its tools', async () => {
    const manager = new McpManager([policy()], { env, waitMs: 10_000 });
    const registry = new ToolRegistry(builtinTools());
    try {
      await manager.connectAll(registry);
      const crashed = await registry.get('mcp__local__crash')?.execute({}, ctx());
      expect(crashed).toContain('서버 프로세스가 끝났습니다');
      const before = registry.get('mcp__local__whoami');
      const [status] = await manager.reconnect(registry, 'local');
      expect(status?.error).toBeNull();
      const after = registry.get('mcp__local__whoami');
      expect(after).toBeDefined();
      expect(after).not.toBe(before);
      expect(await after?.execute({}, ctx())).toContain('"mode":"test"');
      await expect(manager.reconnect(registry, 'nope')).rejects.toThrow('정책에 없는');
    } finally {
      manager.close();
    }
  });

  it('passes the base variables a program needs, the policy values and the named PC variables', () => {
    const out = mcpProcessEnv(policy().stdio!, {
      PATH: '/bin',
      HOME: '/home/a',
      AWS_SECRET: 'no',
      MY_JIRA_TOKEN: 'yes',
    });
    expect(out).toEqual({ PATH: '/bin', HOME: '/home/a', MODE: 'test', JIRA_TOKEN: 'yes' });
  });
});
