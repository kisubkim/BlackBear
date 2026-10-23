// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Box, Static, Text, useApp, useCursor, useStdout } from 'ink';
import { MODE_LABEL, TOOL_REASON_TEXT, availableModes } from '@blackbear/policy';
import type { Agent, EventDispatcher } from '@blackbear/core';
import type { ChatMessage } from '@blackbear/providers';
import { builtinCommands } from './builtin-commands.js';
import type { AppContext, ModelPort, SessionPort } from './builtin-commands.js';
import { completeSlash, parseSlash } from './commands.js';
import type { CommandIo, CommandRegistry, OutputKind } from './commands.js';
import {
  EMPTY_EDITOR,
  InputHistory,
  backspace,
  continuationNewline,
  deleteForward,
  deleteToLineEnd,
  deleteToLineStart,
  deleteWordBefore,
  insert,
  lineEnd,
  lineStart,
  moveHorizontal,
  moveVertical,
  setText,
  wordLeft,
  wordRight,
} from './editor.js';
import type { EditorState } from './editor.js';
import { EditorView } from './EditorView.js';
import { editorCursorPosition, textRows } from './cursor.js';
import type { Key } from './keys.js';
import type { KeySource } from './key-source.js';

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
  keys: KeySource;
  sessions: SessionPort | null;
  models: ModelPort;
  /** Conversation restored with --resume/--continue, shown at start. */
  initialMessages?: readonly ChatMessage[];
  commands?: CommandRegistry<AppContext>;
  /** Interval for flushing streamed text to the screen. */
  flushMs?: number;
}

type LineKind = 'banner' | OutputKind;

interface Line {
  id: number;
  kind: LineKind;
  text: string;
}

const RESTORE_SHOWN = 20;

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

/** Scrollback lines for a restored conversation (tool output is summarized, not reprinted). */
export function transcriptLines(
  messages: readonly ChatMessage[],
): { kind: OutputKind; text: string }[] {
  const out: { kind: OutputKind; text: string }[] = [];
  const shown = messages.slice(-RESTORE_SHOWN);
  if (messages.length > shown.length) {
    out.push({ kind: 'info', text: `(이전 메시지 ${messages.length - shown.length}개 생략)` });
  }
  for (const m of shown) {
    if (m.role === 'user') out.push({ kind: 'user', text: m.content });
    else if (m.role === 'assistant') {
      if (m.content.trim() !== '') out.push({ kind: 'assistant', text: m.content.trimEnd() });
      for (const c of m.toolCalls ?? []) out.push({ kind: 'tool', text: `⚙ ${c.name}` });
    }
  }
  return out;
}

export function App(props: AppProps) {
  const { agent, events, title, subtitle, active, keys, sessions, models, flushMs = 40 } = props;
  const { exit } = useApp();
  const { stdout } = useStdout();
  const { setCursorPosition } = useCursor();
  const commands = useMemo(() => props.commands ?? builtinCommands(), [props.commands]);
  const nextId = useRef(1);
  const [lines, setLines] = useState<Line[]>(() => {
    const initial: Line[] = [
      {
        id: 0,
        kind: 'banner',
        text: `${title}\n${subtitle}\n/help 단축키·명령 · Alt+Enter 줄바꿈 · Esc 취소`,
      },
    ];
    for (const l of transcriptLines(props.initialMessages ?? [])) {
      initial.push({ id: nextId.current++, ...l });
    }
    return initial;
  });
  const [streaming, setStreaming] = useState('');
  const [busy, setBusy] = useState(false);
  const [editor, setEditor] = useState<EditorState>(EMPTY_EDITOR);
  // Bumped after commands that change model/mode/session, to refresh the status line.
  const [, setRevision] = useState(0);
  const buffer = useRef('');
  const editorRef = useRef<EditorState>(EMPTY_EDITOR);
  const busyRef = useRef(false);
  const history = useRef(new InputHistory());

  const push = useCallback((kind: LineKind, text: string) => {
    setLines((prev) => [...prev, { id: nextId.current++, kind, text }]);
  }, []);

  const edit = useCallback((next: EditorState) => {
    editorRef.current = next;
    setEditor(next);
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

  const cancel = useCallback(() => active.controller?.abort(), [active]);

  const commandIo: CommandIo = useMemo(() => ({ print: push, exit }), [push, exit]);
  const context: AppContext = useMemo(
    () => ({
      agent,
      sessions,
      models,
      showHistory: (messages) => {
        for (const l of transcriptLines(messages)) push(l.kind, l.text);
      },
    }),
    [agent, sessions, models, push],
  );

  const submit = useCallback(() => {
    const text = editorRef.current.text;
    if (text.trim() === '') return;
    if (busyRef.current) {
      push('info', '응답이 끝난 뒤 전송할 수 있습니다 (Esc: 응답 취소).');
      return;
    }
    history.current.push(text);
    edit(EMPTY_EDITOR);

    const parsed = parseSlash(text);
    if (parsed) {
      void commands.dispatch(parsed, context, commandIo).finally(() => setRevision((r) => r + 1));
      return;
    }
    push('user', text);
    const controller = new AbortController();
    active.controller = controller;
    busyRef.current = true;
    setBusy(true);
    void agent.runTurn(text, controller.signal).finally(() => {
      if (active.controller === controller) active.controller = null;
      busyRef.current = false;
      setBusy(false);
      setRevision((r) => r + 1);
    });
  }, [active, agent, commandIo, commands, context, edit, push]);

  const cycleMode = useCallback(() => {
    const modes = availableModes(agent.profile);
    if (modes.length <= 1) {
      push('info', `사용 가능한 모드: ${MODE_LABEL[agent.mode]} (다른 모드는 이후 단계에서 제공)`);
      return;
    }
    const next = modes[(modes.indexOf(agent.mode) + 1) % modes.length] ?? 'ask';
    push('info', `모드: ${MODE_LABEL[agent.setMode(next)]}`);
    setRevision((r) => r + 1);
  }, [agent, push]);

  const handleKey = useCallback(
    (key: Key) => {
      const state = editorRef.current;
      switch (key.type) {
        case 'text':
        case 'paste':
          edit(insert(state, key.text));
          return;
        case 'newline':
          edit(insert(state, '\n'));
          return;
        case 'enter': {
          const continued = continuationNewline(state);
          if (continued) edit(continued);
          else submit();
          return;
        }
        case 'backspace':
          edit(backspace(state));
          return;
        case 'delete':
          edit(deleteForward(state));
          return;
        case 'delete-word':
          edit(deleteWordBefore(state));
          return;
        case 'tab': {
          const completed = completeSlash(commands, state.text);
          if (completed) edit(setText(completed));
          return;
        }
        case 'shift-tab':
          cycleMode();
          return;
        case 'escape':
          if (busyRef.current) cancel();
          else edit(EMPTY_EDITOR);
          return;
        case 'move':
          switch (key.to) {
            case 'up':
            case 'down': {
              const moved = moveVertical(state, key.to === 'up' ? -1 : 1);
              if (moved) {
                edit(moved);
                return;
              }
              const recalled =
                key.to === 'up' ? history.current.previous(state.text) : history.current.next();
              if (recalled !== null) edit(setText(recalled));
              return;
            }
            case 'left':
              edit(moveHorizontal(state, -1));
              return;
            case 'right':
              edit(moveHorizontal(state, 1));
              return;
            case 'home':
              edit(lineStart(state));
              return;
            case 'end':
              edit(lineEnd(state));
              return;
            case 'word-left':
              edit(wordLeft(state));
              return;
            case 'word-right':
              edit(wordRight(state));
              return;
          }
          return;
        case 'ctrl':
          switch (key.key) {
            case 'a':
              edit(lineStart(state));
              return;
            case 'e':
              edit(lineEnd(state));
              return;
            case 'u':
              edit(deleteToLineStart(state));
              return;
            case 'k':
              edit(deleteToLineEnd(state));
              return;
            case 'c':
              if (busyRef.current) cancel();
              else if (state.text !== '') edit(EMPTY_EDITOR);
              else exit();
              return;
            case 'd':
              if (state.text === '' && !busyRef.current) exit();
              else edit(deleteForward(state));
              return;
            default:
              return;
          }
        case 'unknown':
          return;
      }
    },
    [cancel, commands, cycleMode, edit, exit, submit],
  );

  useEffect(
    () =>
      keys.subscribe((batch) => {
        for (const key of batch) handleKey(key);
      }),
    [keys, handleKey],
  );

  // Re-render on resize so the real cursor position follows the new wrapping.
  useEffect(() => {
    const onResize = (): void => setRevision((r) => r + 1);
    stdout.on('resize', onResize);
    return () => {
      stdout.off('resize', onResize);
    };
  }, [stdout]);

  // Put the real terminal cursor where the editor cursor is, so the IME
  // composition window and text appear in place rather than below the UI.
  const columns = stdout.columns > 0 ? stdout.columns : 80;
  const showStreaming = busy && streaming !== '';
  const rowsBefore = (showStreaming ? textRows(streaming, columns) : 0) + (busy ? 1 : 0);
  setCursorPosition(editorCursorPosition(editor, columns, rowsBefore));

  const suggestions = /^\/\S*$/.test(editor.text) ? commands.complete(editor.text.slice(1)) : [];
  const sessionLabel = sessions ? (sessions.currentId ?? '새 대화(첫 응답 후 저장)') : '저장 안 함';

  return (
    <Box flexDirection="column">
      <Static items={lines}>{(line) => <LineView key={line.id} line={line} />}</Static>
      {showStreaming ? <Text>{streaming}</Text> : null}
      {busy ? <Text dimColor>… 응답 생성 중 (Esc 또는 Ctrl+C로 취소)</Text> : null}
      <EditorView state={editor} placeholder="메시지를 입력하세요 (/help)" dimmed={busy} />
      {suggestions.length > 0 ? (
        <Text dimColor>{suggestions.map((s) => `/${s}`).join('  ')}</Text>
      ) : null}
      <Text dimColor>
        {`${MODE_LABEL[agent.mode].split(' ')[0]} · ${agent.model} · 세션 ${sessionLabel}`}
      </Text>
    </Box>
  );
}
