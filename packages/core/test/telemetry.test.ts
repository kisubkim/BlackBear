// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { BlackbearError, ErrorCode } from '@blackbear/shared';
import { Logger, MemorySink, OtlpHttpExporter, Telemetry } from '@blackbear/telemetry';
import { Agent, Conversation, EventDispatcher, recordAgentTelemetry } from '@blackbear/core';
import { MockProvider } from '@blackbear/providers';
import type { MockTurn } from '@blackbear/providers';
import { ToolRegistry, builtinTools } from '@blackbear/tools';
import { policyFrom } from '../../policy/test/helpers.js';

/**
 * Shaped like an identifier on purpose: the hardest case for the attribute
 * allowlist, which only lets identifier-shaped strings through.
 */
const MARKER = 'BBLEAK7f3a9c';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function setup(script: MockTurn[], forwardAudit = false) {
  const root = mkdtempSync(join(tmpdir(), 'bb-telemetry-'));
  dirs.push(root);
  writeFileSync(join(root, `${MARKER}-notes.txt`), `내용 ${MARKER} api_key=${MARKER}\n`);
  const sink = new MemorySink();
  const bodies: string[] = [];
  const urls: string[] = [];
  const fakeFetch = ((input: string | URL | Request, init?: RequestInit) => {
    urls.push(String(input));
    bodies.push(String(init?.body));
    return Promise.resolve(new Response('', { status: 200 }));
  }) as typeof fetch;
  let clock = 0;
  const telemetry = new Telemetry({
    now: () => (clock += 5),
    exporter: new OtlpHttpExporter({
      tracesUrl: 'https://otel.test/v1/traces',
      metricsUrl: 'https://otel.test/v1/metrics',
      logsUrl: 'https://otel.test/v1/logs',
      serviceVersion: '0.0.0',
      fetch: fakeFetch,
    }),
  });
  const logger = new Logger({ level: 'debug', sink });
  // Audit records forwarded to the collector too (ADR 0012).
  if (forwardAudit) logger.forwardAudit((r) => telemetry.audit(r));
  const events = new EventDispatcher();
  const registry = new ToolRegistry(builtinTools());
  const agent = new Agent(new Conversation(`system ${MARKER}`), {
    provider: new MockProvider({ script }),
    model: 'mock-echo',
    tools: registry,
    policy: policyFrom({
      schemaVersion: 3,
      modelProfiles: { 'mock-echo': {} },
      tools: { allowed: ['read_file', 'list_dir'] },
    }),
    events,
    logger,
    maxIterations: 4,
    turnTimeoutMs: 5_000,
    maxContextChars: 100_000,
    workspaceRoot: root,
  });
  recordAgentTelemetry(events, telemetry, {
    current: () => ({ model: agent.model, mode: agent.mode, provider: agent.llm.id }),
    knownTool: (name) => registry.get(name) !== undefined,
  });
  return { agent, telemetry, sink, bodies, urls };
}

describe('agent telemetry (ADR 0011)', () => {
  it('records turns, first-token time, tools and denials as spans and metrics', async () => {
    const { agent, telemetry, bodies, urls } = setup([
      {
        text: '읽어 볼게요',
        toolCalls: [
          { name: 'list_dir', arguments: { path: '.' } },
          { name: 'made_up_tool', arguments: {} },
        ],
      },
      { text: '끝' },
    ]);
    await agent.runTurn('목록');
    const s = telemetry.summary();
    expect(s).toMatchObject({ turns: 1, toolCalls: 1, denials: 1 });
    expect(s.ttftAvgMs).toBeGreaterThan(0);
    expect(s.outputRateAvg).toBeGreaterThan(0);
    const denials = telemetry.metrics().find((m) => m.name === 'bb.policy.denials');
    // A tool name the model made up is model output: reported as "unknown".
    expect(denials?.points[0]?.attributes).toEqual({
      'bb.tool.name': 'unknown',
      'bb.reason': 'unknown_tool',
    });
    await telemetry.shutdown();
    expect(urls).toEqual(['https://otel.test/v1/traces', 'https://otel.test/v1/metrics']);
    const traces = JSON.parse(bodies[0] ?? '{}') as {
      resourceSpans: { scopeSpans: { spans: { name: string; parentSpanId?: string }[] }[] }[];
    };
    const spans = traces.resourceSpans[0]?.scopeSpans[0]?.spans ?? [];
    expect(spans.map((sp) => sp.name).sort()).toEqual(['bb.tool', 'bb.tool', 'bb.turn']);
    expect(spans.filter((sp) => sp.parentSpanId).length).toBe(2);
  });

  it('never lets prompts, file contents, paths, answers or errors leave in logs, spans or metrics', async () => {
    const { agent, telemetry, sink, bodies } = setup(
      [
        {
          text: `답변에도 ${MARKER} 를 넣습니다 `,
          toolCalls: [
            { name: 'read_file', arguments: { path: `${MARKER}-notes.txt` } },
            { name: 'list_dir', arguments: { path: '.' } },
            { name: `${MARKER}_tool`, arguments: { value: MARKER } },
          ],
        },
        { text: `요약: ${MARKER}` },
        {
          text: `중간 ${MARKER} `,
          error: new BlackbearError(ErrorCode.ProviderServerError, `서버 오류 ${MARKER}`, {
            hint: MARKER,
          }),
        },
      ],
      true,
    );
    await agent.runTurn(`이 파일 ${MARKER}-notes.txt 를 읽어줘 ${MARKER}`);
    await agent.runTurn(`다시 ${MARKER}`);
    agent.conversation.append({ role: 'user', content: MARKER });
    await telemetry.shutdown();

    // The data did flow: the model saw the marker, and something was exported.
    expect(JSON.stringify(agent.conversation.messages)).toContain(MARKER);
    expect(bodies.length).toBeGreaterThan(0);
    // Audit records went out as OTLP logs too.
    expect(bodies.some((b) => b.includes('resourceLogs'))).toBe(true);
    expect(telemetry.summary().turns).toBe(2);

    const everything = [
      JSON.stringify(sink.records),
      ...bodies,
      JSON.stringify(telemetry.metrics()),
    ].join('\n');
    expect(everything.toLowerCase()).not.toContain(MARKER.toLowerCase());
  });
});
