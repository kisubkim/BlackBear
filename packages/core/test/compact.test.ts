// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { describe, expect, it } from 'vitest';
import {
  Agent,
  Conversation,
  EventDispatcher,
  SUMMARY_ACK,
  SUMMARY_MARK,
  compactSplit,
  compactTranscript,
} from '@blackbear/core';
import { MockProvider } from '@blackbear/providers';
import type { ChatMessage, MockTurn } from '@blackbear/providers';
import { ToolRegistry, builtinTools } from '@blackbear/tools';
import { policyFrom } from '../../policy/test/helpers.js';

const history: ChatMessage[] = [
  { role: 'user', content: '로그인 기능 만들어줘' },
  {
    role: 'assistant',
    content: '파일을 볼게요',
    toolCalls: [{ id: 'c1', name: 'read_file', arguments: '{"path":"src/auth.ts"}' }],
  },
  { role: 'tool', toolCallId: 'c1', name: 'read_file', content: 'x'.repeat(5000) },
  { role: 'assistant', content: 'auth.ts에 login()을 추가했습니다' },
  { role: 'user', content: '테스트도 추가해' },
  { role: 'assistant', content: '추가했습니다' },
  { role: 'user', content: '이제 문서 정리해' },
  { role: 'assistant', content: '정리했습니다' },
];

function agentWith(script: MockTurn[], messages: ChatMessage[] = history) {
  const provider = new MockProvider({ script });
  const conversation = new Conversation('system');
  conversation.replace(messages);
  const agent = new Agent(conversation, {
    provider,
    model: 'mock-echo',
    tools: new ToolRegistry(builtinTools()),
    policy: policyFrom({ schemaVersion: 3, modelProfiles: { 'mock-echo': {} } }),
    events: new EventDispatcher(),
    maxIterations: 2,
    turnTimeoutMs: 5_000,
    maxContextChars: 100_000,
    workspaceRoot: '.',
  });
  return { agent, provider };
}

describe('compaction helpers (ADR 0010)', () => {
  it('keeps the last two requests and everything after them', () => {
    expect(compactSplit(history, 2)).toBe(4);
    expect(compactSplit(history.slice(4), 2)).toBeNull();
  });

  it('shortens tool output and drops the oldest part first, keeping an earlier summary', () => {
    const text = compactTranscript(history.slice(0, 4), 100_000);
    expect(text).toContain('사용자: 로그인 기능 만들어줘');
    expect(text).toContain('(도구 호출 read_file: {"path":"src/auth.ts"})');
    expect(text).toContain('자 생략');
    const withSummary: ChatMessage[] = [
      { role: 'user', content: `${SUMMARY_MARK} 예전\n\n## 목표\n- A` },
      { role: 'assistant', content: SUMMARY_ACK },
      ...history.slice(0, 4),
    ];
    const short = compactTranscript(withSummary, 200);
    expect(short.startsWith(`사용자: ${SUMMARY_MARK}`)).toBe(true);
    expect(short).toContain('길어서 생략');
  });
});

describe('Agent.compact', () => {
  it('replaces the older part with a summary and reports the sizes', async () => {
    const { agent, provider } = agentWith([{ text: '## 목표\n- 로그인 기능' }]);
    const result = await agent.compact(new AbortController().signal, '테스트 위치');
    expect(result.status).toBe('compacted');
    expect(result.messagesBefore).toBe(8);
    expect(result.messagesAfter).toBe(6);
    expect(result.after?.used).toBeLessThan(result.before.used);
    const [summary, ack, ...rest] = agent.conversation.messages;
    expect(summary?.content).toBe(`${SUMMARY_MARK} 로그인 기능 만들어줘\n\n## 목표\n- 로그인 기능`);
    expect(ack).toEqual({ role: 'assistant', content: SUMMARY_ACK });
    expect(rest.map((m) => m.content)).toEqual([
      '테스트도 추가해',
      '추가했습니다',
      '이제 문서 정리해',
      '정리했습니다',
    ]);
    // No tools for the summarizer; the focus goes into the request.
    expect(provider.requests[0]?.tools).toEqual([]);
    expect(provider.requests[0]?.messages[1]?.content).toContain(
      '특히 이것을 자세히 남기세요: 테스트 위치',
    );
  });

  it('leaves the conversation as it was when there is nothing to do, on failure or cancel', async () => {
    const short = agentWith([{ text: '요약' }], history.slice(4));
    expect((await short.agent.compact(new AbortController().signal)).status).toBe('nothing');

    const empty = agentWith([{ text: '   ' }]);
    const failed = await empty.agent.compact(new AbortController().signal);
    expect(failed.status).toBe('failed');
    expect(empty.agent.conversation.messages).toEqual(history);

    const slow = agentWith([{ text: '느린 요약 '.repeat(50) }]);
    const controller = new AbortController();
    controller.abort();
    const cancelled = await slow.agent.compact(controller.signal);
    expect(cancelled.status).toBe('cancelled');
    expect(slow.agent.conversation.messages).toEqual(history);
  });
});
