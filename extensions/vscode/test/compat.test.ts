// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { loadRuntime, serve } from '@blackbear/engine';
import type { Io } from '@blackbear/engine';
import { MockProvider } from '@blackbear/providers';
import type { MockTurn } from '@blackbear/providers';
import { ChatModel } from '../src/chat.js';
import { BlackbearClient, PROTOCOL_MISMATCH } from '../src/client.js';
import type { ClientHandlers, Spawn } from '../src/client.js';
import type { ApprovalRequest, UserQuestion } from '../src/protocol.js';
import { MODE_DESCRIPTIONS, MODE_LABELS } from '../src/protocol.js';
import { AGENT_MODES, MODE_DESCRIPTION, MODE_LABEL } from '@blackbear/policy';

/**
 * The extension's client against the real engine server (ADR 0017), wired
 * through in-memory pipes in place of a child process.
 */

interface FakeChild extends EventEmitter {
  stdin: PassThrough;
  stdout: PassThrough;
  stderr: PassThrough;
  kill: () => boolean;
}

function fakeChild(): FakeChild {
  const child = new EventEmitter() as FakeChild;
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.kill = () => {
    child.emit('exit', null);
    return true;
  };
  return child;
}

const WRITE_POLICY = {
  tools: { allowed: ['create_file'] },
  modes: { allowed: ['manual'], approval: { write: 'ask' } },
};
const createFile: MockTurn[] = [
  { toolCalls: [{ name: 'create_file', arguments: { path: 'a.txt', content: 'hi' } }] },
  { text: '만들었습니다' },
];

/** A spawn that runs the engine server in this process. */
function engineSpawn(policy: object, script?: MockTurn[]) {
  const home = mkdtempSync(join(tmpdir(), 'bb-ext-'));
  const systemPath = join(home, 'policy.json');
  writeFileSync(
    systemPath,
    JSON.stringify({ schemaVersion: 3, modelProfiles: { '*': { maxMode: 'auto' } }, ...policy }),
  );
  const calls: { command: string; args: string[]; shell: unknown }[] = [];
  const spawn: Spawn = (command, args, options) => {
    calls.push({ command, args, shell: options.shell });
    const child = fakeChild();
    const io: Io = {
      stdout: { write: () => true },
      stderr: { write: () => true },
      stdinIsTty: false,
      env: { BLACKBEAR_HOME: home },
      cwd: home,
    };
    const runtime = loadRuntime({ mock: true }, io, {
      systemPolicyPath: systemPath,
      version: '9.9.9',
    });
    void serve({
      runtime,
      input: createInterface({ input: child.stdin }),
      write: (line) => child.stdout.write(`${line}\n`),
      ...(script
        ? {
            provider: {
              provider: new MockProvider({ script }),
              model: 'mock-echo',
              apiKeyMissing: false,
            },
          }
        : {}),
    }).then((code) => child.emit('exit', code));
    return child as unknown as ChildProcess;
  };
  return { home, spawn, calls };
}

function recorder() {
  const model = new ChatModel();
  const approvals: { id: string; request: ApprovalRequest }[] = [];
  const closed: string[] = [];
  const exits: { code: number | null; expected: boolean }[] = [];
  const handlers: ClientHandlers = {
    onEvent: (e) => model.apply(e),
    onApproval: (id, request) => {
      approvals.push({ id, request });
      model.openApproval(id, request);
    },
    onApprovalClosed: (id) => {
      closed.push(id);
      model.closeApproval(id);
    },
    onStderr: () => undefined,
    onExit: (code, expected) => exits.push({ code, expected }),
  };
  return { model, approvals, closed, exits, handlers };
}

const waitUntil = async (check: () => boolean): Promise<void> => {
  for (let i = 0; i < 400 && !check(); i++) await new Promise((r) => setTimeout(r, 5));
  if (!check()) throw new Error('timed out');
};

describe('extension client against the engine server', () => {
  it('starts without a shell, initializes and streams a reply into the chat model', async () => {
    const engine = engineSpawn({});
    const r = recorder();
    const client = new BlackbearClient({
      command: 'node.exe',
      args: ['blackbear.mjs', 'serve', '--stdio'],
      cwd: engine.home,
      spawn: engine.spawn,
      handlers: r.handlers,
    });
    const info = await client.start();
    expect(info).toMatchObject({ protocolVersion: 1, version: '9.9.9', model: 'mock-echo' });
    expect(engine.calls).toEqual([
      { command: 'node.exe', args: ['blackbear.mjs', 'serve', '--stdio'], shell: false },
    ]);
    r.model.addUser('안녕');
    const result = await client.prompt('안녕');
    expect(result.status).toBe('completed');
    const rows = r.model.snapshot().rows;
    expect(rows[0]).toEqual({ kind: 'user', text: '안녕' });
    expect(rows[1]).toMatchObject({ kind: 'assistant', streaming: false });
    expect(r.model.busy).toBe(false);
    await client.stop();
    expect(r.exits).toEqual([{ code: 0, expected: true }]);
  });

  it('shows approval questions and writes the file only after "approve"', async () => {
    const engine = engineSpawn(WRITE_POLICY, createFile);
    const r = recorder();
    const client = new BlackbearClient({
      command: 'bb',
      args: [],
      cwd: engine.home,
      spawn: engine.spawn,
      handlers: r.handlers,
    });
    await client.start();
    const turn = client.prompt('파일 만들어');
    await waitUntil(() => r.approvals.length === 1);
    const asked = r.approvals[0]!;
    expect(asked.request).toMatchObject({ tool: 'create_file', category: 'write' });
    expect(asked.request.preview?.path).toBe('a.txt');
    expect(r.model.snapshot().approvals).toHaveLength(1);
    expect(existsSync(join(engine.home, 'a.txt'))).toBe(false);
    client.answerApproval(asked.id, { approved: true, scope: 'once' });
    expect(r.closed).toEqual([asked.id]);
    expect((await turn).status).toBe('completed');
    expect(existsSync(join(engine.home, 'a.txt'))).toBe(true);
    expect(r.model.snapshot().rows.some((row) => row.kind === 'file')).toBe(true);
    await client.stop();
  });

  it('refuses an open question when the turn is cancelled', async () => {
    const engine = engineSpawn(WRITE_POLICY, createFile);
    const r = recorder();
    const client = new BlackbearClient({
      command: 'bb',
      args: [],
      cwd: engine.home,
      spawn: engine.spawn,
      handlers: r.handlers,
    });
    await client.start();
    const turn = client.prompt('파일 만들어');
    await waitUntil(() => r.approvals.length === 1);
    client.cancel();
    expect((await turn).status).toBe('cancelled');
    await waitUntil(() => r.closed.length === 1);
    expect(r.model.snapshot().approvals).toEqual([]);
    expect(existsSync(join(engine.home, 'a.txt'))).toBe(false);
    await client.stop();
  });

  it('refuses open questions when it stops', async () => {
    const engine = engineSpawn(WRITE_POLICY, createFile);
    const r = recorder();
    const client = new BlackbearClient({
      command: 'bb',
      args: [],
      cwd: engine.home,
      spawn: engine.spawn,
      handlers: r.handlers,
    });
    await client.start();
    void client.prompt('파일 만들어').catch(() => undefined);
    await waitUntil(() => r.approvals.length === 1);
    await client.stop();
    expect(r.closed).toEqual([r.approvals[0]!.id]);
    expect(existsSync(join(engine.home, 'a.txt'))).toBe(false);
    expect(client.running).toBe(false);
  });

  it('limits modes to what the policy allows', async () => {
    const engine = engineSpawn({ modes: { allowed: ['plan', 'manual'] } });
    const r = recorder();
    const client = new BlackbearClient({
      command: 'bb',
      args: [],
      cwd: engine.home,
      spawn: engine.spawn,
      handlers: r.handlers,
    });
    const info = await client.start();
    expect(info.modes).toEqual(['plan', 'manual']);
    const state = await client.setMode('auto');
    expect(state.mode).not.toBe('auto');
    await client.stop();
  });

  it('names every mode as the terminal does, research included', () => {
    for (const mode of AGENT_MODES) {
      expect(MODE_LABELS[mode]).toBe(MODE_LABEL[mode]);
      expect(MODE_DESCRIPTIONS[mode]).toBe(MODE_DESCRIPTION[mode]);
    }
  });

  it('says when a move into research mode emptied the conversation (ADR 0021 §8)', async () => {
    const engine = engineSpawn({
      tools: { allowed: ['read_file', 'web_search'] },
      web: { search: { url: 'http://127.0.0.1:9' } },
    });
    const r = recorder();
    const client = new BlackbearClient({
      command: 'bb',
      args: [],
      cwd: engine.home,
      spawn: engine.spawn,
      handlers: r.handlers,
    });
    const info = await client.start();
    expect(info.modes).toContain('research');
    await client.prompt('작업');
    const moved = await client.setMode('research');
    expect(moved).toMatchObject({ mode: 'research', conversationReset: true });
    await client.stop();
  });

  it('passes the BB_ code when the start is refused, and stops the process', async () => {
    const home = mkdtempSync(join(tmpdir(), 'bb-ext-'));
    const config = join(home, 'config.json');
    writeFileSync(
      config,
      JSON.stringify({ provider: { baseUrl: 'http://10.9.9.9:8000/v1', model: 'm' } }),
    );
    const r = recorder();
    const spawn: Spawn = () => {
      const child = fakeChild();
      const io: Io = {
        stdout: { write: () => true },
        stderr: { write: () => true },
        stdinIsTty: false,
        env: { BLACKBEAR_HOME: home },
        cwd: home,
      };
      const runtime = loadRuntime({ config }, io, { systemPolicyPath: join(home, 'none.json') });
      // A session to resume that is not there (a refused LLM server no longer stops the start).
      void serve({
        runtime,
        sessionOptions: { resume: 'no-such-session' },
        input: createInterface({ input: child.stdin }),
        write: (line) => child.stdout.write(`${line}\n`),
      }).then((code) => child.emit('exit', code));
      return child as unknown as ChildProcess;
    };
    const client = new BlackbearClient({
      command: 'bb',
      args: [],
      cwd: home,
      spawn,
      handlers: r.handlers,
    });
    await expect(client.start()).rejects.toMatchObject({
      code: -32000,
      data: { code: 'BB_SESSION_NOT_FOUND' },
    });
    expect(client.running).toBe(false);
    expect(r.exits).toEqual([{ code: 0, expected: true }]);
  });
});

describe('extension client protocol checks', () => {
  it('rejects a server that speaks another protocol version', async () => {
    const r = recorder();
    const spawn: Spawn = () => {
      const child = fakeChild();
      createInterface({ input: child.stdin }).on('line', (line) => {
        const m = JSON.parse(line) as { id: number; method: string };
        if (m.method === 'initialize') {
          child.stdout.write(
            `${JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: 99 } })}\n`,
          );
        }
      });
      child.stdin.on('finish', () => child.emit('exit', 0));
      return child as unknown as ChildProcess;
    };
    const client = new BlackbearClient({
      command: 'bb',
      args: [],
      cwd: '.',
      spawn,
      handlers: r.handlers,
    });
    await expect(client.start()).rejects.toThrow(PROTOCOL_MISMATCH(99));
    expect(client.running).toBe(false);
  });

  it('reports an unexpected exit and fails open requests', async () => {
    const r = recorder();
    let child: FakeChild | undefined;
    const spawn: Spawn = () => {
      child = fakeChild();
      createInterface({ input: child.stdin }).on('line', (line) => {
        const m = JSON.parse(line) as { id: number; method: string };
        if (m.method === 'initialize') {
          child!.stdout.write(
            `${JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: 1, modes: [] } })}\n`,
          );
        }
      });
      return child as unknown as ChildProcess;
    };
    const client = new BlackbearClient({
      command: 'bb',
      args: [],
      cwd: '.',
      spawn,
      handlers: r.handlers,
    });
    await client.start();
    const pending = client.prompt('x');
    child!.emit('exit', 3);
    await expect(pending).rejects.toThrow('흑곰이 종료되었습니다.');
    expect(r.exits).toEqual([{ code: 3, expected: false }]);
    expect(client.running).toBe(false);
  });
});

describe('extension client: questions and saved conversations', () => {
  const asks: MockTurn[] = [
    {
      toolCalls: [
        { name: 'ask_user', arguments: { question: '어느 쪽?', options: ['왼쪽', '오른쪽'] } },
      ],
    },
    { text: '알겠습니다' },
  ];

  function withQuestions() {
    const r = recorder();
    const questions: { id: string; question: UserQuestion }[] = [];
    const closed: string[] = [];
    const handlers: ClientHandlers = {
      ...r.handlers,
      onQuestion: (id, question) => {
        questions.push({ id, question });
        r.model.openQuestion(id, question);
      },
      onQuestionClosed: (id) => {
        closed.push(id);
        r.model.closeQuestion(id);
      },
    };
    return { ...r, questions, closed, handlers };
  }

  it('shows the model question and sends the chosen option', async () => {
    const engine = engineSpawn({}, asks);
    const r = withQuestions();
    const client = new BlackbearClient({
      command: 'bb',
      args: [],
      cwd: engine.home,
      spawn: engine.spawn,
      handlers: r.handlers,
    });
    const info = await client.start();
    expect(info.features).toEqual(['questions', 'sessions', 'research', 'subagents', 'panels']);
    const turn = client.prompt('골라');
    await waitUntil(() => r.questions.length === 1);
    expect(r.questions[0]!.question).toEqual({ question: '어느 쪽?', options: ['왼쪽', '오른쪽'] });
    expect(r.model.snapshot().questions).toHaveLength(1);
    client.answerQuestion(r.questions[0]!.id, { kind: 'choice', index: 0 });
    expect((await turn).status).toBe('completed');
    const tool = r.model.snapshot().rows.find((row) => row.kind === 'tool');
    expect(tool).toMatchObject({ name: 'ask_user', result: '답: 왼쪽' });
    expect(r.model.snapshot().questions).toEqual([]);
    await client.stop();
  });

  it('closes the question when the turn is cancelled', async () => {
    const engine = engineSpawn({}, asks);
    const r = withQuestions();
    const client = new BlackbearClient({
      command: 'bb',
      args: [],
      cwd: engine.home,
      spawn: engine.spawn,
      handlers: r.handlers,
    });
    await client.start();
    const turn = client.prompt('골라');
    await waitUntil(() => r.questions.length === 1);
    client.cancel();
    expect((await turn).status).toBe('cancelled');
    await waitUntil(() => r.closed.length === 1);
    expect(r.model.snapshot().questions).toEqual([]);
    await client.stop();
  });

  it('does not get questions when it cannot show them', async () => {
    const engine = engineSpawn({}, asks);
    const r = recorder();
    const client = new BlackbearClient({
      command: 'bb',
      args: [],
      cwd: engine.home,
      spawn: engine.spawn,
      handlers: r.handlers,
    });
    await client.start();
    await client.prompt('골라');
    const tool = r.model.snapshot().rows.find((row) => row.kind === 'tool');
    expect(tool).toMatchObject({ status: 'denied' });
    await client.stop();
  });

  it('lists saved conversations and resumes one into the chat model', async () => {
    const engine = engineSpawn({});
    const r = recorder();
    const client = new BlackbearClient({
      command: 'bb',
      args: [],
      cwd: engine.home,
      spawn: engine.spawn,
      handlers: r.handlers,
    });
    await client.start();
    const first = (await client.prompt('첫 대화')).sessionId;
    await client.newSession();
    await client.prompt('두 번째');
    const list = await client.sessions();
    expect(list.sessions.map((s) => s.id)).toContain(first);
    const resumed = await client.resume(first!);
    r.model.clear();
    r.model.load(resumed.messages);
    const rows = r.model.snapshot().rows;
    expect(rows[0]).toEqual({ kind: 'user', text: '첫 대화' });
    expect(rows[1]).toMatchObject({ kind: 'assistant', streaming: false });
    expect(resumed.sessionId).toBe(first);
    await client.stop();
  });
});
