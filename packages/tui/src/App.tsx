// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Box, Static, Text, useApp, useCursor, useStdout } from 'ink';
import { MODE_LABEL, TOOL_REASON_TEXT, availableModes } from '@blackbear/policy';
import type { Agent, EventDispatcher } from '@blackbear/core';
import type { ChatMessage } from '@blackbear/providers';
import { builtinCommands } from './builtin-commands.js';
import type { AppContext, ModelPort, SessionPort } from './builtin-commands.js';
import { parseSlash } from './commands.js';
import type { CommandIo, CommandRegistry, OutputKind } from './commands.js';
import {
  EMPTY_EDITOR,
  InputHistory,
  backspace,
  continuationNewline,
  cursorPosition,
  deleteForward,
  deleteToLineEnd,
  deleteToLineStart,
  deleteWordBefore,
  insert,
  lineEnd,
  lineStart,
  lines as editorLines,
  moveHorizontal,
  moveVertical,
  setText,
  wordLeft,
  wordRight,
} from './editor.js';
import type { EditorState } from './editor.js';
import { EditorView } from './EditorView.js';
import { EDITOR_PREFIX_WIDTH, editorCursorPosition, wrappedRows } from './cursor.js';
import { computeLiveLayout, scrollbackRows } from './live-layout.js';
import { moveSelection, slashPopup } from './popup.js';
import type { PopupItem, SlashPopup } from './popup.js';
import { padToWidth, textWidth, truncateToWidth } from './width.js';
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
  /** Keep the input pinned to the bottom of the terminal (default true). */
  pinInput?: boolean;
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
const PLACEHOLDER = '메시지를 입력하세요 (/ 명령)';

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

const popupLabel = (item: PopupItem): string => `/${item.name}${item.args ? ` ${item.args}` : ''}`;

/**
 * One row per command. Rows are aligned by display width (Hangul = 2 columns)
 * and cut to the terminal width, so they never wrap: a wrapped row would make
 * the live region taller than the layout planned.
 */
function PopupView({ popup, columns }: { popup: SlashPopup; columns: number }) {
  const labelWidth = Math.max(...popup.items.map((i) => textWidth(popupLabel(i))));
  return (
    <Box flexDirection="column">
      {popup.visible.map((item, i) => {
        const selected = popup.offset + i === popup.selected;
        const row = `${selected ? '› ' : '  '}${padToWidth(popupLabel(item), labelWidth)}  ${item.description}`;
        return (
          <Text
            key={item.name}
            color={selected ? 'cyan' : undefined}
            dimColor={!selected}
            wrap="truncate"
          >
            {truncateToWidth(row, Math.max(1, columns - 1))}
          </Text>
        );
      })}
    </Box>
  );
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

/** Rows the editor occupies, matching EditorView (cursor block and placeholder included). */
function editorRows(state: EditorState, columns: number): number {
  if (state.text === '') return wrappedRows(`›  ${PLACEHOLDER}`, columns);
  const { line, column } = cursorPosition(state);
  const pad = ' '.repeat(EDITOR_PREFIX_WIDTH);
  return editorLines(state).reduce((sum, text, i) => {
    const atEnd = i === line && column >= Array.from(text).length;
    return sum + wrappedRows(`${pad}${text}${atEnd ? ' ' : ''}`, columns);
  }, 0);
}

export function App(props: AppProps) {
  const { agent, events, title, subtitle, active, keys, sessions, models, flushMs = 40 } = props;
  const pinInput = props.pinInput ?? true;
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
  const [selected, setSelected] = useState(0);
  // Bumped after commands that change model/mode/session, to refresh the status line.
  const [, setRevision] = useState(0);
  const buffer = useRef('');
  const editorRef = useRef<EditorState>(EMPTY_EDITOR);
  const busyRef = useRef(false);
  const selectedRef = useRef(0);
  // Editor text for which the popup was dismissed with Esc.
  const dismissedRef = useRef<string | null>(null);
  const history = useRef(new InputHistory());
  // Live-region bookkeeping for the pinned layout.
  const reservedRef = useRef<number | null>(null);
  const staticCountRef = useRef(0);

  const push = useCallback((kind: LineKind, text: string) => {
    setLines((prev) => [...prev, { id: nextId.current++, kind, text }]);
  }, []);

  const select = useCallback((index: number) => {
    selectedRef.current = index;
    setSelected(index);
  }, []);

  const edit = useCallback(
    (next: EditorState) => {
      if (next.text !== editorRef.current.text) {
        select(0);
        dismissedRef.current = null;
      }
      editorRef.current = next;
      setEditor(next);
    },
    [select],
  );

  /** The popup for the current editor text, or null when hidden. */
  const currentPopup = useCallback((): SlashPopup | null => {
    const text = editorRef.current.text;
    if (dismissedRef.current === text) return null;
    return slashPopup(commands, text, selectedRef.current);
  }, [commands]);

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

  /** Keys handled by the open slash popup. Returns true when consumed. */
  const handlePopupKey = useCallback(
    (key: Key, popup: SlashPopup): boolean => {
      const item = popup.items[popup.selected];
      if (!item) return false;
      switch (key.type) {
        case 'move':
          if (key.to === 'up' || key.to === 'down') {
            select(moveSelection(popup, key.to === 'up' ? -1 : 1));
            return true;
          }
          return false;
        case 'tab':
          edit(setText(`/${item.name} `));
          return true;
        case 'enter':
          // Commands with a required argument (`<…>`) get completed; the rest run right away.
          if (item.args?.startsWith('<')) edit(setText(`/${item.name} `));
          else {
            edit(setText(`/${item.name}`));
            submit();
          }
          return true;
        case 'escape':
          dismissedRef.current = editorRef.current.text;
          setRevision((r) => r + 1);
          return true;
        default:
          return false;
      }
    },
    [edit, select, submit],
  );

  const handleKey = useCallback(
    (key: Key) => {
      const popup = currentPopup();
      if (popup && handlePopupKey(key, popup)) return;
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
        case 'tab':
          return;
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
    [cancel, currentPopup, cycleMode, edit, exit, handlePopupKey, submit],
  );

  useEffect(
    () =>
      keys.subscribe((batch) => {
        for (const key of batch) handleKey(key);
      }),
    [keys, handleKey],
  );

  // Re-render on resize so layout and cursor follow the new terminal size.
  useEffect(() => {
    const onResize = (): void => setRevision((r) => r + 1);
    stdout.on('resize', onResize);
    return () => {
      stdout.off('resize', onResize);
    };
  }, [stdout]);

  const columns = stdout.columns > 0 ? stdout.columns : 80;
  const rows = stdout.rows > 0 ? stdout.rows : 24;
  const popup =
    dismissedRef.current === editor.text ? null : slashPopup(commands, editor.text, selected);

  // Scrollback printed since the previous render takes over space reserved above the live region.
  const newLines = lines.slice(staticCountRef.current);
  staticCountRef.current = lines.length;
  const newStaticRows = newLines.reduce(
    (sum, l) => sum + scrollbackRows(l.text, columns, l.kind === 'user' ? 2 : 0),
    0,
  );
  const busyRows = busy ? 1 : 0;
  const popupRows = popup ? popup.visible.length : 0;
  const fixedRows = busyRows + 1 + popupRows + editorRows(editor, columns) + 1;
  const layout = computeLiveLayout({
    rows,
    columns,
    reserved: pinInput ? (reservedRef.current ?? rows - 1) : 0,
    newStaticRows,
    fixedRows,
    streaming: busy ? streaming : '',
  });
  reservedRef.current = layout.height;

  // Put the real terminal cursor where the editor cursor is, so the IME
  // composition window and text appear in place rather than below the UI.
  const rowsBeforeEditor = layout.pad + layout.streamRows + busyRows + 1 + popupRows;
  setCursorPosition(editorCursorPosition(editor, columns, rowsBeforeEditor));

  const sessionLabel = sessions ? (sessions.currentId ?? '새 대화(첫 응답 후 저장)') : '저장 안 함';
  const status = popup
    ? `↑↓ 선택 · Enter 실행 · Tab 완성 · Esc 닫기   (${popup.selected + 1}/${popup.items.length})`
    : `${MODE_LABEL[agent.mode].split(' ')[0]} · ${agent.model} · 세션 ${sessionLabel}`;

  return (
    <Box flexDirection="column">
      <Static items={lines}>{(line) => <LineView key={line.id} line={line} />}</Static>
      {layout.pad > 0 ? <Box height={layout.pad} /> : null}
      {layout.streamText !== '' ? <Text>{layout.streamText}</Text> : null}
      {busy ? (
        <Text dimColor wrap="truncate">
          {truncateToWidth('… 응답 생성 중 (Esc 또는 Ctrl+C로 취소)', Math.max(1, columns - 1))}
        </Text>
      ) : null}
      <Text dimColor>{'─'.repeat(columns)}</Text>
      {popup ? <PopupView popup={popup} columns={columns} /> : null}
      <EditorView state={editor} placeholder={PLACEHOLDER} dimmed={busy} />
      <Text dimColor wrap="truncate">
        {truncateToWidth(status, Math.max(1, columns - 1))}
      </Text>
    </Box>
  );
}
