// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { mkdtempSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createProvider, createSession, loadRuntime } from '@blackbear/engine';
import type { Io } from '@blackbear/engine';

let server: Server;
let url: string;

beforeAll(async () => {
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (d: Buffer) => (body += d.toString('utf8')));
    req.on('end', () => {
      const msg = JSON.parse(body) as { id?: number; method: string };
      if (msg.id === undefined) {
        res.writeHead(202).end();
        return;
      }
      const result =
        msg.method === 'initialize'
          ? { protocolVersion: '2025-06-18', capabilities: {} }
          : { tools: [{ name: 'lookup', description: '찾기', inputSchema: { type: 'object' } }] };
      res.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': 'x' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  url = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}/mcp`;
});
afterAll(() => server.close());

function runtimeWith(servers: Record<string, unknown>) {
  const dir = mkdtempSync(join(tmpdir(), 'bb-mcp-engine-'));
  const systemPolicyPath = join(dir, 'policy.json');
  writeFileSync(
    systemPolicyPath,
    JSON.stringify({
      schemaVersion: 3,
      modelProfiles: { '*': { maxMode: 'manual' } },
      mcp: { servers },
    }),
  );
  const io: Io = {
    stdout: { write: () => true },
    stderr: { write: () => true },
    stdinIsTty: false,
    env: { BLACKBEAR_HOME: join(dir, 'home') },
    cwd: dir,
  };
  return loadRuntime({ mock: true }, io, { systemPolicyPath, version: '9.9.9' });
}

describe('MCP servers in a session (ADR 0035)', () => {
  it('connects at start and reports a server that does not answer', async () => {
    const rt = runtimeWith({
      lookup: { url, category: 'read', description: '사내 검색' },
      down: { url: 'http://127.0.0.1:9/mcp' },
    });
    const session = await createSession(rt, createProvider(rt), { ephemeral: true });
    try {
      expect(session.mcp.status().map((s) => [s.name, s.tools, s.error === null])).toEqual([
        ['down', [], false],
        ['lookup', ['lookup'], true],
      ]);
    } finally {
      session.close();
    }
  });
});
