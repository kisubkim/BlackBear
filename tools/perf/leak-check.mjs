// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

/**
 * Memory leak check (`npm run perf:leak`, needs `npm run build`). Runs long
 * scenarios against the built packages and measures the heap after forced
 * garbage collection. The conversation is cleared regularly (as /new or
 * /compact would), so whatever keeps growing is retained by something else.
 *
 *   A. agent loop: turns with streamed text, tool calls, telemetry and logging
 *   B. full-screen TUI: typed questions, tool lines, /new
 *   C. telemetry: export failing for a long time (the queues must stay capped)
 *
 * A scenario fails when the heap grows more than LIMIT_PER_TURN bytes per
 * turn between the warm-up and the end (fitted over several checkpoints).
 */

import { EventEmitter } from 'node:events';
import { setTimeout } from 'node:timers';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Like the blackbear executable (bin.ts): React in production mode, chosen when it is
// first loaded, so the packages are imported after this line.
process.env.NODE_ENV ??= 'production';
const { createElement } = await import('react');
const { render } = await import('ink');
const { Agent, Conversation, EventDispatcher, recordAgentTelemetry } =
  await import('@blackbear/core');
const { AdminPolicySchema, UserConfigSchema, resolvePolicy } = await import('@blackbear/policy');
const { Logger, RotatingFileSink, Telemetry } = await import('@blackbear/telemetry');
const { ToolRegistry, builtinTools } = await import('@blackbear/tools');
const { AlertCenter, App, ManualKeySource, PromptApprovals } = await import('@blackbear/tui');

if (typeof globalThis.gc !== 'function') {
  process.stderr.write('node --expose-gc 로 실행하세요 (npm run perf:leak)\n');
  process.exit(2);
}

const LIMIT_PER_TURN = 2_048;
const MB = 1024 * 1024;
const work = mkdtempSync(join(tmpdir(), 'bb-leak-'));
mkdirSync(join(work, 'src'));
writeFileSync(join(work, 'src', 'a.ts'), 'export const a = 1;\n'.repeat(200));

const policy = resolvePolicy({
  admin: {
    source: { status: 'loaded', path: 'leak.json' },
    policy: AdminPolicySchema.parse({
      schemaVersion: 3,
      tools: { allowed: ['read_file', 'list_dir', 'search_text', 'current_time'] },
      modelProfiles: { leak: { maxMode: 'auto' } },
    }),
  },
  user: { source: { status: 'absent', path: 'u' }, config: UserConfigSchema.parse({}) },
});

/** A fast in-process model: text in chunks, and a tool call on every other request. */
function provider() {
  let n = 0;
  return {
    id: 'leak',
    label: 'leak',
    supportsTools: true,
    listModels: async () => [{ id: 'leak', ownedBy: 'test' }],
    async *streamChat(request) {
      n++;
      const last = request.messages.at(-1);
      if (last?.role === 'user' && n % 2 === 1) {
        yield {
          type: 'tool_call',
          call: {
            id: `c${n}`,
            name: n % 4 === 1 ? 'read_file' : 'list_dir',
            arguments: n % 4 === 1 ? '{"path":"src/a.ts"}' : '{"path":"."}',
          },
        };
        yield {
          type: 'finish',
          reason: 'tool_calls',
          usage: { promptTokens: 500, completionTokens: 5 },
        };
        return;
      }
      for (const word of '답변 문장이 여러 조각으로 나뉘어 스트리밍됩니다. '.repeat(4).split(' ')) {
        yield { type: 'text', delta: `${word} ` };
      }
      yield { type: 'finish', reason: 'stop', usage: { promptTokens: 600, completionTokens: 40 } };
    },
  };
}

function heap() {
  globalThis.gc();
  globalThis.gc();
  return process.memoryUsage().heapUsed;
}

/** Least-squares slope of heap over turns (bytes per turn). */
function slope(points) {
  const n = points.length;
  const mx = points.reduce((s, p) => s + p.turn, 0) / n;
  const my = points.reduce((s, p) => s + p.heap, 0) / n;
  const num = points.reduce((s, p) => s + (p.turn - mx) * (p.heap - my), 0);
  const den = points.reduce((s, p) => s + (p.turn - mx) ** 2, 0);
  return num / den;
}

const results = [];
function report(name, points) {
  const perTurn = slope(points.slice(1)); // first point = after warm-up
  const ok = perTurn < LIMIT_PER_TURN;
  results.push(ok);
  process.stdout.write(
    `${ok ? 'PASS' : 'FAIL'} ${name}: ${points.map((p) => `${p.turn}턴 ${(p.heap / MB).toFixed(1)}MB`).join(' → ')} · 턴당 ${Math.round(perTurn)}B\n`,
  );
}

async function scenarioAgent(turns) {
  const events = new EventDispatcher();
  const logger = new Logger({
    level: 'info',
    sink: new RotatingFileSink({ dir: join(work, 'logs-a'), maxBytes: 5 * MB }),
  });
  const telemetry = Telemetry.local();
  const registry = new ToolRegistry(builtinTools());
  const agent = new Agent(new Conversation('system'), {
    provider: provider(),
    model: 'leak',
    mode: 'auto',
    tools: registry,
    policy,
    events,
    logger,
    maxIterations: 4,
    turnTimeoutMs: 10_000,
    maxContextChars: 60_000,
    workspaceRoot: work,
  });
  recordAgentTelemetry(events, telemetry, {
    current: () => ({ model: agent.model, mode: agent.mode, provider: 'leak' }),
    knownTool: (name) => registry.get(name) !== undefined,
  });
  const points = [];
  for (let t = 1; t <= turns; t++) {
    await agent.runTurn(`질문 ${t}`);
    if (t % 20 === 0) agent.conversation.clear();
    if (t % (turns / 5) === 0 || t === 100) points.push({ turn: t, heap: heap() });
  }
  report('A 에이전트 루프', points);
}

class Screen extends EventEmitter {
  columns = 100;
  rows = 30;
  last = '';
  write = (frame) => {
    this.last = frame;
    return true;
  };
}

async function scenarioTui(turns) {
  const events = new EventDispatcher();
  const agent = new Agent(new Conversation('system'), {
    provider: provider(),
    model: 'leak',
    mode: 'auto',
    tools: new ToolRegistry(builtinTools()),
    policy,
    events,
    approvals: new PromptApprovals(),
    maxIterations: 4,
    turnTimeoutMs: 10_000,
    maxContextChars: 60_000,
    workspaceRoot: work,
  });
  const keys = new ManualKeySource();
  const screen = new Screen();
  const stdin = Object.assign(new EventEmitter(), {
    isTTY: true,
    setRawMode() {},
    setEncoding() {},
    resume() {},
    pause() {},
    ref() {},
    unref() {},
    read: () => null,
  });
  // Counted, not a busy flag: a fast turn can start and end between two checks.
  let ended = 0;
  events.on('turn_end', () => ended++);
  const app = render(
    createElement(App, {
      agent,
      events,
      banner: { name: 'Blackbear', version: '0', tagline: '', target: 'leak', hint: '' },
      statusRows: () => [],
      active: { controller: null },
      keys,
      sessions: null,
      models: { list: async () => [], select: async () => ({ ok: true }) },
      alerts: new AlertCenter(),
      flushMs: 5,
      activityFrameMs: 20,
      shimmerFrameMs: 20,
    }),
    { stdout: screen, stdin, exitOnCtrlC: false, patchConsole: false, incrementalRendering: false },
  );
  const until = async (check) => {
    while (!check()) await new Promise((r) => setTimeout(r, 2));
  };
  const points = [];
  for (let t = 1; t <= turns; t++) {
    keys.send(`질문 ${t}`);
    keys.send('\r');
    await until(() => ended >= t);
    if (t % 20 === 0) {
      keys.send('/new');
      keys.send('\r');
      await new Promise((r) => setTimeout(r, 20));
    }
    if (t % (turns / 5) === 0 || t === 50) points.push({ turn: t, heap: heap() });
    if (process.env.BB_LEAK_SNAPSHOT && (t === 100 || t === turns)) {
      heap();
      process.stdout
        .write(`snapshot ${(await import('node:v8')).writeHeapSnapshot(join(process.env.BB_LEAK_SNAPSHOT, `tui-${t}.heapsnapshot`))}
`);
    }
  }
  app.unmount();
  report('B 전체 화면 TUI', points);
}

async function scenarioTelemetry(rounds) {
  const telemetry = new Telemetry({
    exporter: { export: async () => ({ ok: false, error: 'network' }) },
  });
  const points = [];
  for (let t = 1; t <= rounds; t++) {
    for (let i = 0; i < 50; i++) {
      const span = telemetry.startSpan('bb.turn', { 'bb.model': 'leak' });
      telemetry.record('bb.turn.duration', i, { 'bb.status': 'completed' });
      span.end('ok');
      telemetry.audit({
        ts: new Date().toISOString(),
        level: 'info',
        category: 'security',
        event: 'security.x',
      });
    }
    if (t % 10 === 0) await telemetry.flush();
    if (t % (rounds / 5) === 0 || t === 50) points.push({ turn: t, heap: heap() });
  }
  report('C 텔레메트리(전송 실패 지속)', points);
}

try {
  if (!process.env.BB_LEAK_ONLY || process.env.BB_LEAK_ONLY === 'A')
    await scenarioAgent(Number(process.env.BB_LEAK_TURNS ?? 1500));
  if (!process.env.BB_LEAK_ONLY || process.env.BB_LEAK_ONLY === 'B')
    await scenarioTui(Number(process.env.BB_LEAK_TUI_TURNS ?? 3000));
  if (!process.env.BB_LEAK_ONLY || process.env.BB_LEAK_ONLY === 'C') await scenarioTelemetry(500);
} finally {
  rmSync(work, { recursive: true, force: true });
}
process.exit(results.every(Boolean) ? 0 : 1);
