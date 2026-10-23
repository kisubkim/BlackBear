// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Box, Static, Text, useApp, useCursor, useStdout } from 'ink';
import { MODE_LABEL, TOOL_REASON_TEXT, availableModes } from '@blackbear/policy';
import type { Agent, EventDispatcher } from '@blackbear/core';
import type { ChatMessage } from '@blackbear/providers';
import { bannerRows } from './banner.js';
import type { BannerInfo, BannerRow } from './banner.js';
import { builtinCommands } from './builtin-commands.js';
import type { AppContext, ModelChoice, ModelPort, SessionPort } from './builtin-commands.js';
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
import { computeLiveLayout } from './live-layout.js';
import { moveSelection, popupRowCount, slashPopup } from './popup.js';
import type { SlashPopup } from './popup.js';
import { padToWidth, textWidth, truncateToWidth } from './width.js';
import type { Key } from './keys.js';
import type { KeySource } from './key-source.js';

export interface ActiveTurn {
  controller: AbortController | null;
}

export interface AppProps {
  agent: Agent;
  events: EventDispatcher;
  banner: BannerInfo;
  /** Lines for /status (server, limits, policy). */
  statusLines: () => string[];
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
  /**
   * Changed by the host after it cleared the screen (e.g. on resize): the
   * scrollback is printed again from the top and the layout restarts.
   */
  layoutEpoch?: number;
  /**
   * Asks the host to clear the screen and Ink's output state so the whole
   * scrollback can be printed again (used by /new and /resume).
   */
  requestRedraw?: () => void;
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
const QUEUE_SHOWN = 3;

function BannerView({ rows }: { rows: BannerRow[] }) {
  return (
    <Box flexDirection="column">
      {rows.map((r, i) => (
        <Text key={i} wrap="truncate">
          <Text color="gray">{r.art}</Text>
          {r.tone === 'title' ? (
            <Text bold color="white">
              {r.text}
            </Text>
          ) : (
            <Text dimColor={r.tone === 'dim'}>{r.text}</Text>
          )}
        </Text>
      ))}
    </Box>
  );
}

/** Width of the gutter that holds a message's prefix symbol; text hangs after it. */
const GUTTER = 2;
const USER_PREFIX = '› ';
// U+2726 is a neutral-width symbol, unlike bullets such as U+25CF that render 2 columns wide in CJK locales.
const ASSISTANT_PREFIX = '✦ ';

/** A conversation message: blank line above, prefix in a gutter, text with a hanging indent. */
function MessageView({
  prefix,
  color,
  children,
}: {
  prefix: string;
  color: string;
  children: string;
}) {
  return (
    <Box marginTop={1} flexDirection="row">
      <Box width={GUTTER} flexShrink={0}>
        <Text color={color} bold>
          {prefix}
        </Text>
      </Box>
      <Box flexGrow={1}>
        <Text>{children}</Text>
      </Box>
    </Box>
  );
}

function LineView({ line, banner }: { line: Line; banner: BannerRow[] }) {
  switch (line.kind) {
    case 'banner':
      return <BannerView rows={banner} />;
    case 'user':
      return (
        <MessageView prefix={USER_PREFIX} color="green">
          {line.text}
        </MessageView>
      );
    case 'assistant':
      return (
        <MessageView prefix={ASSISTANT_PREFIX} color="cyan">
          {line.text}
        </MessageView>
      );
    case 'tool':
      return (
        <Box paddingLeft={GUTTER}>
          <Text color="yellow">{line.text}</Text>
        </Box>
      );
    case 'error':
      return (
        <Box paddingLeft={GUTTER}>
          <Text color="red">{line.text}</Text>
        </Box>
      );
    case 'info':
      return <Text dimColor>{line.text}</Text>;
  }
}

/** Rows a scrollback line takes, matching LineView (margins and gutter included). */
function lineRows(line: Line, columns: number, bannerHeight: number): number {
  switch (line.kind) {
    case 'banner':
      return bannerHeight;
    case 'user':
    case 'assistant':
      return 1 + wrappedRows(line.text, columns - GUTTER);
    case 'tool':
    case 'error':
      return wrappedRows(line.text, columns - GUTTER);
    case 'info':
      return wrappedRows(line.text, columns);
  }
}

/**
 * One row per item. Rows are aligned by display width (Hangul = 2 columns)
 * and cut to the terminal width, so they never wrap: a wrapped row would make
 * the live region taller than the layout planned.
 */
function PopupView({ popup, columns }: { popup: SlashPopup; columns: number }) {
  const max = Math.max(1, columns - 1);
  // Long labels (session titles) get at most half the width so descriptions stay visible.
  const labelWidth = Math.min(
    Math.max(...popup.items.map((i) => textWidth(i.label))),
    Math.max(8, Math.floor(columns / 2)),
  );
  return (
    <Box flexDirection="column">
      {popup.visible.map((item, i) => {
        const selected = popup.offset + i === popup.selected;
        const label = padToWidth(truncateToWidth(item.label, labelWidth), labelWidth);
        const row = `${selected ? '› ' : '  '}${label}  ${item.description}`;
        return (
          <Box key={item.key} flexDirection="column">
            <Text color={selected ? 'cyan' : undefined} dimColor={!selected} wrap="truncate">
              {truncateToWidth(row, max)}
            </Text>
            {item.detail ? (
              <Text dimColor wrap="truncate">
                {truncateToWidth(`    ${item.detail}`, max)}
              </Text>
            ) : null}
          </Box>
        );
      })}
    </Box>
  );
}

/** Queued inputs, one row each (first line only). */
function queueRows(queue: readonly string[], columns: number): string[] {
  const rows = queue
    .slice(0, QUEUE_SHOWN)
    .map((q) => truncateToWidth(`⏳ 대기 › ${q.split('\n')[0] ?? ''}`, Math.max(1, columns - 1)));
  if (queue.length > QUEUE_SHOWN) rows.push(`   … 외 ${queue.length - QUEUE_SHOWN}개`);
  return rows;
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
  const { agent, events, active, keys, sessions, models, requestRedraw, flushMs = 40 } = props;
  const pinInput = props.pinInput ?? true;
  const layoutEpoch = props.layoutEpoch ?? 0;
  const { exit } = useApp();
  const { stdout } = useStdout();
  const { setCursorPosition } = useCursor();
  const commands = useMemo(() => props.commands ?? builtinCommands(), [props.commands]);
  const nextId = useRef(1);
  const [lines, setLines] = useState<Line[]>(() => {
    const initial: Line[] = [{ id: 0, kind: 'banner', text: '' }];
    for (const l of transcriptLines(props.initialMessages ?? [])) {
      initial.push({ id: nextId.current++, ...l });
    }
    return initial;
  });
  const [streaming, setStreaming] = useState('');
  const [busy, setBusy] = useState(false);
  const [editor, setEditor] = useState<EditorState>(EMPTY_EDITOR);
  const [selected, setSelected] = useState(0);
  const [queue, setQueue] = useState<string[]>([]);
  const [modelChoices, setModelChoices] = useState<readonly ModelChoice[]>([]);
  // Bumped after commands that change model/mode/session, to refresh the status line.
  const [, setRevision] = useState(0);
  const buffer = useRef('');
  const editorRef = useRef<EditorState>(EMPTY_EDITOR);
  const busyRef = useRef(false);
  const queueRef = useRef<string[]>([]);
  const selectedRef = useRef(0);
  // Editor text for which the popup was dismissed with Esc.
  const dismissedRef = useRef<string | null>(null);
  const history = useRef(new InputHistory());
  // Live-region bookkeeping for the pinned layout.
  const reservedRef = useRef<number | null>(null);
  const staticCountRef = useRef(0);
  // Bumped when the conversation on screen is replaced (/new, /resume).
  const [screenEpoch, setScreenEpoch] = useState(0);
  const staticKey = `${layoutEpoch}:${screenEpoch}`;
  const epochRef = useRef(staticKey);

  const push = useCallback((kind: LineKind, text: string) => {
    setLines((prev) => [...prev, { id: nextId.current++, kind, text }]);
  }, []);

  const setQueued = useCallback((next: string[]) => {
    queueRef.current = next;
    setQueue(next);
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

  // Model list for /model choices; a failure only leaves the list empty.
  useEffect(() => {
    let alive = true;
    models
      .list()
      .then((list) => {
        if (alive) setModelChoices(list);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [models]);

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

  const commandIo: CommandIo = useMemo(() => ({ print: push, exit }), [push, exit]);
  const context: AppContext = useMemo(
    () => ({
      agent,
      sessions,
      models,
      modelChoices,
      statusLines: props.statusLines,
      resetScreen: (messages, note) => {
        const next: Line[] = [{ id: nextId.current++, kind: 'banner', text: '' }];
        for (const l of transcriptLines(messages)) next.push({ id: nextId.current++, ...l });
        if (note) next.push({ id: nextId.current++, kind: 'info', text: note });
        setLines(next);
        setScreenEpoch((e) => e + 1);
        requestRedraw?.();
      },
    }),
    [agent, sessions, models, modelChoices, props.statusLines, push, requestRedraw],
  );

  /**
   * Runs one input (command or message); when it finishes, the next queued
   * input runs. Inputs typed during a turn wait in the queue.
   */
  const run = useCallback(
    (text: string) => {
      const next = (): void => {
        const [head, ...rest] = queueRef.current;
        if (head === undefined) return;
        setQueued(rest);
        run(head);
      };
      const parsed = parseSlash(text);
      if (parsed) {
        void commands.dispatch(parsed, context, commandIo).finally(() => {
          setRevision((r) => r + 1);
          next();
        });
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
        next();
      });
    },
    [active, agent, commandIo, commands, context, push, setQueued],
  );

  const submit = useCallback(() => {
    const text = editorRef.current.text;
    if (text.trim() === '') return;
    history.current.push(text);
    edit(EMPTY_EDITOR);
    if (busyRef.current) {
      if (parseSlash(text)?.name === 'exit' || parseSlash(text)?.name === 'quit') {
        active.controller?.abort();
        exit();
        return;
      }
      setQueued([...queueRef.current, text]);
      return;
    }
    run(text);
  }, [active, edit, exit, run, setQueued]);

  /** Cancels the running turn and returns queued inputs to the editor so nothing is lost. */
  const cancel = useCallback(() => {
    const queued = queueRef.current;
    setQueued([]);
    if (queued.length > 0) {
      const current = editorRef.current.text;
      edit(setText([...queued, current].filter((t) => t !== '').join('\n')));
    }
    active.controller?.abort();
  }, [active, edit, setQueued]);

  const cycleMode = useCallback(() => {
    const modes = availableModes(agent.profile);
    if (modes.length <= 1) {
      push('info', `사용 가능한 모드: ${MODE_LABEL[agent.mode]} (다른 모드는 이후 단계에서 제공)`);
      return;
    }
    const nextMode = modes[(modes.indexOf(agent.mode) + 1) % modes.length] ?? 'ask';
    push('info', `모드: ${MODE_LABEL[agent.setMode(nextMode)]}`);
    setRevision((r) => r + 1);
  }, [agent, push]);

  /** The popup for the current editor text, or null when hidden. */
  const currentPopup = useCallback((): SlashPopup | null => {
    const text = editorRef.current.text;
    if (dismissedRef.current === text) return null;
    return slashPopup(commands, text, selectedRef.current, context);
  }, [commands, context]);

  /** Keys handled by the open popup. Returns true when consumed. */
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
          edit(setText(item.fill));
          return true;
        case 'enter':
          if (item.run === null) edit(setText(item.fill));
          else {
            edit(setText(item.run));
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
  const banner = bannerRows(props.banner, columns);

  // After the host cleared the screen, everything is printed again from the top.
  if (epochRef.current !== staticKey) {
    epochRef.current = staticKey;
    staticCountRef.current = 0;
    reservedRef.current = null;
  }

  const popup =
    dismissedRef.current === editor.text
      ? null
      : slashPopup(commands, editor.text, selected, context);

  // Scrollback printed since the previous render takes over space reserved for the live region.
  const newLines = lines.slice(staticCountRef.current);
  staticCountRef.current = lines.length;
  const newStaticRows = newLines.reduce((sum, l) => sum + lineRows(l, columns, banner.length), 0);
  const queued = queueRows(queue, columns);
  const streamingNow = busy ? streaming : '';
  // Before the first token the busy line stands in for the answer, with the same blank line above.
  const busyRows = busy ? (streamingNow === '' ? 2 : 1) : 0;
  const popupRows = popupRowCount(popup);
  const fixedRows = busyRows + queued.length + popupRows + 1 + editorRows(editor, columns) + 1;
  const layout = computeLiveLayout({
    rows,
    columns,
    reserved: pinInput ? (reservedRef.current ?? rows - 1) : 0,
    newStaticRows,
    fixedRows,
    streaming: streamingNow,
    streamColumns: columns - GUTTER,
    streamOverheadRows: 1,
  });
  reservedRef.current = layout.height;

  // Put the real terminal cursor where the editor cursor is, so the IME
  // composition window and text appear in place rather than below the UI.
  const rowsBeforeEditor =
    layout.streamRows + busyRows + layout.pad + queued.length + popupRows + 1;
  setCursorPosition(editorCursorPosition(editor, columns, rowsBeforeEditor));

  const popupHint = popup
    ? `↑↓ 선택 · Enter ${popup.kind === 'argument' ? '선택' : '실행'} · Tab 완성 · Esc 닫기   (${popup.selected + 1}/${popup.items.length})`
    : null;
  const modeName = MODE_LABEL[agent.mode].split(' ')[0] ?? agent.mode;
  // Mode and model get their own colors; the model name is cut so the line never wraps.
  const modelText = truncateToWidth(
    agent.model,
    Math.max(4, columns - 1 - textWidth(modeName) - 14),
  );
  const busyText = '… 응답 생성 중 (Esc 취소 · 입력 후 Enter는 대기열에 추가)';

  return (
    <Box flexDirection="column">
      <Static key={staticKey} items={lines}>
        {(line) => <LineView key={line.id} line={line} banner={banner} />}
      </Static>
      {/* Streamed text starts right below the last output and grows downward. */}
      {layout.streamText !== '' ? (
        <MessageView prefix={ASSISTANT_PREFIX} color="cyan">
          {layout.streamText}
        </MessageView>
      ) : null}
      {busy ? (
        <Box marginTop={layout.streamText === '' ? 1 : 0} paddingLeft={GUTTER}>
          <Text dimColor wrap="truncate">
            {truncateToWidth(busyText, Math.max(1, columns - 1 - GUTTER))}
          </Text>
        </Box>
      ) : null}
      {layout.pad > 0 ? <Box height={layout.pad} /> : null}
      {queued.map((q, i) => (
        <Text key={i} color="yellow" dimColor wrap="truncate">
          {q}
        </Text>
      ))}
      {/* The list opens upward over the blank area, so the separator and input stay put. */}
      {popup ? <PopupView popup={popup} columns={columns} /> : null}
      <Text dimColor>{'─'.repeat(columns)}</Text>
      <EditorView state={editor} placeholder={PLACEHOLDER} dimmed={false} />
      {popupHint ? (
        <Text dimColor wrap="truncate">
          {truncateToWidth(popupHint, Math.max(1, columns - 1))}
        </Text>
      ) : (
        <Text wrap="truncate">
          <Text color="magenta" bold>
            {modeName}
          </Text>
          <Text dimColor>{' · '}</Text>
          <Text color="cyan">{modelText}</Text>
          <Text dimColor>{'  /status'}</Text>
        </Text>
      )}
    </Box>
  );
}
