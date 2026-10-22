// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { useCallback, useEffect, useRef, useState } from 'react';
import { Box, Static, Text, useApp, useInput } from 'ink';
import TextInput from 'ink-text-input';
import { TOOL_REASON_TEXT } from '@blackbear/policy';
import type { Agent, EventDispatcher } from '@blackbear/core';

export interface ActiveTurn {
  controller: AbortController | null;
}

export interface AppProps {
  agent: Agent;
  events: EventDispatcher;
  title: string;
  subtitle: string;
  /** Shared with the process signal handlers so SIGTERM can cancel the running turn. */
  active: ActiveTurn;
  /** Interval for flushing streamed text to the screen. */
  flushMs?: number;
}

type LineKind = 'banner' | 'user' | 'assistant' | 'tool' | 'error' | 'info';

interface Line {
  id: number;
  kind: LineKind;
  text: string;
}

const HELP =
  '명령: /help 도움말 · /clear 대화 초기화 · /exit 종료 | Esc: 응답 취소 · Ctrl+C: 취소 또는 종료';

function LineView({ line }: { line: Line }) {
  switch (line.kind) {
    case 'banner':
      return <Text color="cyan">{line.text}</Text>;
    case 'user':
      return (
        <Text>
          <Text color="green" bold>
            {'› '}
          </Text>
          {line.text}
        </Text>
      );
    case 'assistant':
      return <Text>{line.text}</Text>;
    case 'tool':
      return <Text color="yellow">{line.text}</Text>;
    case 'error':
      return <Text color="red">{line.text}</Text>;
    case 'info':
      return <Text dimColor>{line.text}</Text>;
  }
}

export function App({ agent, events, title, subtitle, active, flushMs = 40 }: AppProps) {
  const { exit } = useApp();
  const nextId = useRef(1);
  const [lines, setLines] = useState<Line[]>(() => [
    { id: 0, kind: 'banner', text: `${title}\n${subtitle}\n${HELP}` },
  ]);
  const [streaming, setStreaming] = useState('');
  const [busy, setBusy] = useState(false);
  const [input, setInput] = useState('');
  const buffer = useRef('');

  const push = useCallback((kind: LineKind, text: string) => {
    setLines((prev) => [...prev, { id: nextId.current++, kind, text }]);
  }, []);

  useEffect(() => {
    const offs = [
      events.on('turn_start', () => {
        buffer.current = '';
      }),
      events.on('assistant_delta', (e) => {
        buffer.current += e.delta;
      }),
      events.on('assistant_message', (e) => {
        buffer.current = '';
        setStreaming('');
        if (e.text.trim() !== '') push('assistant', e.text.trimEnd());
      }),
      events.on('tool_call', (e) => push('tool', `⚙ ${e.toolName} 실행 중…`)),
      events.on('tool_result', (e) =>
        push('tool', `${e.ok ? '✓' : '✗'} ${e.toolName} (${e.summary})`),
      ),
      events.on('tool_denied', (e) =>
        push(
          'tool',
          `⛔ ${e.toolName} 거부됨: ${e.reason === 'unknown_tool' ? '알 수 없는 도구' : TOOL_REASON_TEXT[e.reason]}`,
        ),
      ),
      events.on('context_trimmed', (e) =>
        push(
          'info',
          `  오래된 메시지 ${e.droppedMessages}개를 이번 요청의 컨텍스트에서 제외했습니다 (약 ${e.estimatedTokens} 토큰)`,
        ),
      ),
      events.on('error', (e) => push('error', `[${e.code}] ${e.message}`)),
      events.on('turn_end', (e) => {
        // A cancelled/failed stream never produced assistant_message: keep what was shown.
        if (buffer.current.trim() !== '')
          push('assistant', `${buffer.current.trimEnd()} …(중단됨)`);
        buffer.current = '';
        setStreaming('');
        if (e.status === 'completed' && e.usage && e.usage.completionTokens > 0) {
          push('info', `  ${e.iterations}회 반복 · 출력 ${e.usage.completionTokens} 토큰`);
        }
      }),
    ];
    return () => {
      for (const off of offs) off();
    };
  }, [events, push]);

  // Throttle re-renders while streaming instead of rendering every delta.
  useEffect(() => {
    if (!busy) return undefined;
    const timer = setInterval(() => setStreaming(buffer.current), flushMs);
    return () => clearInterval(timer);
  }, [busy, flushMs]);

  const cancel = useCallback(() => {
    active.controller?.abort();
  }, [active]);

  useInput((ch, key) => {
    if (key.ctrl && ch === 'c') {
      if (busy) cancel();
      else exit();
      return;
    }
    if (key.escape && busy) cancel();
  });

  const submit = useCallback(
    (value: string) => {
      const text = value.trim();
      setInput('');
      if (text === '' || busy) return;
      if (text === '/exit' || text === '/quit') {
        exit();
        return;
      }
      if (text === '/help') {
        push('info', HELP);
        return;
      }
      if (text === '/clear') {
        agent.conversation.clear();
        push('info', '대화 기록을 초기화했습니다.');
        return;
      }
      if (text.startsWith('/')) {
        push('error', `알 수 없는 명령입니다: ${text}`);
        return;
      }
      push('user', text);
      const controller = new AbortController();
      active.controller = controller;
      setBusy(true);
      void agent.runTurn(text, controller.signal).finally(() => {
        if (active.controller === controller) active.controller = null;
        setBusy(false);
      });
    },
    [agent, active, busy, exit, push],
  );

  return (
    <Box flexDirection="column">
      <Static items={lines}>{(line) => <LineView key={line.id} line={line} />}</Static>
      {busy && streaming !== '' ? <Text>{streaming}</Text> : null}
      {busy ? (
        <Text dimColor>… 응답 생성 중 (Esc 또는 Ctrl+C로 취소)</Text>
      ) : (
        <Box>
          <Text color="green" bold>
            {'› '}
          </Text>
          <TextInput
            value={input}
            onChange={setInput}
            onSubmit={submit}
            placeholder="메시지를 입력하세요"
          />
        </Box>
      )}
    </Box>
  );
}
