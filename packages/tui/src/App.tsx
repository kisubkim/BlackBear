// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Box, Text, useApp, useCursor, useStdout } from 'ink';
import {
  APPROVAL_DENY_TEXT,
  MODE_LABEL,
  TOOL_REASON_TEXT,
  availableModes,
} from '@blackbear/policy';
import type { Agent, EventDispatcher, ToolDeniedReason } from '@blackbear/core';
import type { ChatMessage } from '@blackbear/providers';
import { approvalChoices } from './approvals.js';
import type { PendingApproval, PromptApprovals } from './approvals.js';
import { bannerRows } from './banner.js';
import type { BannerInfo } from './banner.js';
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
import { EDITOR_PREFIX_WIDTH, editorCursorPosition, wrapLikeInk, wrappedRows } from './cursor.js';
import { moveSelection, popupRowCount, slashPopup } from './popup.js';
import type { PopupItem, SlashPopup } from './popup.js';
import { GUTTER, TranscriptRows, lineRows, stickyPrompt, viewport } from './transcript.js';
import type { DisplayRow, Line, LineKind } from './transcript.js';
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
  /** Interval for flushing streamed text to the screen. */
  flushMs?: number;
  /** Interval of the activity indicator animation. */
  activityFrameMs?: number;
  /** Approval questions from the agent; without it the agent refuses "ask" calls itself. */
  approvals?: PromptApprovals;
}

const RESTORE_SHOWN = 20;
const PLACEHOLDER = '메시지를 입력하세요 (/ 명령)';
const QUEUE_SHOWN = 3;
const STICKY_MAX_ROWS = 2;
const WHEEL_ROWS = 3;
/** Rows of the live answer use an id that never collides with transcript lines. */
const STREAM_LINE_ID = -1;

/** Shown while waiting for the first token; one is picked per turn (Blackbear is a bear). */
export const THINKING_VERBS = [
  '곰곰이 생각하는 중',
  '꿀단지 뒤지는 중',
  '코드 냄새 맡는 중',
  '굴 속에서 궁리하는 중',
  '연어 낚는 중',
  '발톱으로 메모하는 중',
] as const;
/** Animation frames of the indicator: the diamond pulses between filled and hollow. */
const ACTIVITY_FRAMES = ['✦', '✧'] as const;

type Activity =
  | { phase: 'idle' }
  | { phase: 'thinking' | 'writing'; since: number; verb: string }
  | { phase: 'tool' | 'approval'; since: number; verb: string; tool: string };

function activityText(activity: Activity, now: number): string {
  if (activity.phase === 'idle') return '';
  const seconds = Math.max(0, Math.floor((now - activity.since) / 1000));
  let what: string;
  switch (activity.phase) {
    case 'thinking':
      what = activity.verb;
      break;
    case 'writing':
      what = '답변 쓰는 중';
      break;
    case 'tool':
      what = `도구 실행 중: ${activity.tool}`;
      break;
    case 'approval':
      return `승인 기다리는 중: ${activity.tool} (${seconds}초 · ↑↓·Enter 또는 1/2/3 · Esc 거부)`;
  }
  return `${what}… (${seconds}초 · Esc 취소 · 입력 후 Enter는 대기열에 추가)`;
}

function RowView({ row, columns }: { row: DisplayRow; columns: number }) {
  const max = Math.max(1, columns);
  switch (row.tone) {
    case 'banner':
      return (
        <Text wrap="truncate">
          <Text color="gray">{row.art ?? ''}</Text>
          {row.bannerTone === 'title' ? (
            <Text bold color="white">
              {row.text}
            </Text>
          ) : (
            <Text dimColor={row.bannerTone === 'dim'}>{row.text}</Text>
          )}
        </Text>
      );
    case 'user':
    case 'assistant':
      return (
        <Text wrap="truncate">
          <Text color={row.tone === 'user' ? 'green' : 'cyan'} bold>
            {row.gutter}
          </Text>
          {row.text}
        </Text>
      );
    case 'tool':
      return (
        <Text wrap="truncate" color="yellow">
          {row.gutter + row.text}
        </Text>
      );
    case 'detail':
      return (
        <Text wrap="truncate" dimColor>
          {truncateToWidth(row.gutter + row.text, max)}
        </Text>
      );
    case 'error':
      return (
        <Text wrap="truncate" color="red">
          {row.gutter + row.text}
        </Text>
      );
    case 'info':
    case 'busy':
      return (
        <Text wrap="truncate" dimColor>
          {truncateToWidth(row.gutter + row.text, max)}
        </Text>
      );
    case 'blank':
      return <Text> </Text>;
  }
}

/**
 * One row per item. Rows are aligned by display width (Hangul = 2 columns)
 * and cut to the terminal width, so they never wrap: a wrapped row would make
 * the screen taller than the layout planned.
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

/** Rows of the approval question: a heading and one row per choice. */
const APPROVAL_ROWS = 4;

function ApprovalView({
  pending,
  selected,
  columns,
}: {
  pending: PendingApproval;
  selected: number;
  columns: number;
}) {
  const max = Math.max(1, columns - 1);
  const { tool, summary } = pending.request;
  return (
    <Box flexDirection="column">
      <Text color="yellow" bold wrap="truncate">
        {truncateToWidth(`? 도구 실행 승인: ${tool}${summary ? ` · ${summary}` : ''}`, max)}
      </Text>
      {approvalChoices(pending.request).map((choice, i) => (
        <Text
          key={choice.key}
          color={i === selected ? 'cyan' : undefined}
          dimColor={i !== selected}
          wrap="truncate"
        >
          {truncateToWidth(`${i === selected ? '› ' : '  '}${choice.key}. ${choice.label}`, max)}
        </Text>
      ))}
    </Box>
  );
}

function deniedText(reason: ToolDeniedReason): string {
  switch (reason) {
    case 'unknown_tool':
      return '알 수 없는 도구';
    case 'approval_policy':
      return APPROVAL_DENY_TEXT.policy;
    case 'approval_user':
      return APPROVAL_DENY_TEXT.user;
    case 'approval_non_interactive':
      return APPROVAL_DENY_TEXT.non_interactive;
    default:
      return TOOL_REASON_TEXT[reason];
  }
}

/** Queued inputs, one row each (first line only). */
function queueRows(queue: readonly string[], columns: number): string[] {
  const rows = queue
    .slice(0, QUEUE_SHOWN)
    .map((q) => truncateToWidth(`⏳ 대기 › ${q.split('\n')[0] ?? ''}`, Math.max(1, columns - 1)));
  if (queue.length > QUEUE_SHOWN) rows.push(`   … 외 ${queue.length - QUEUE_SHOWN}개`);
  return rows;
}

/** The prompt pinned at the top: up to two rows on a gray background, full width. */
function stickyRows(prompt: Line, columns: number): string[] {
  const width = Math.max(1, columns - 1 - GUTTER);
  const wrapped = wrapLikeInk(prompt.text, width).split('\n');
  const shown = wrapped.slice(0, STICKY_MAX_ROWS);
  if (wrapped.length > STICKY_MAX_ROWS) {
    const last = shown.length - 1;
    shown[last] = truncateToWidth(`${shown[last] ?? ''}…`, width);
  }
  return shown.map((text, i) => padToWidth(` ${i === 0 ? '› ' : '  '}${text}`, columns));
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

/** Where things are on screen after the last render (for mouse clicks and scrolling). */
interface ScreenMap {
  viewHeight: number;
  total: number;
  /** 0-based screen row of the first popup row, or -1 without a popup. */
  popupTop: number;
  popup: SlashPopup | null;
}

export function App(props: AppProps) {
  const { agent, events, active, keys, sessions, models, flushMs = 40 } = props;
  const activityFrameMs = props.activityFrameMs ?? 400;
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
  const [activity, setActivity] = useState<Activity>({ phase: 'idle' });
  const [frame, setFrame] = useState(0);
  // Bumped after commands that change model/mode, on scroll and on resize.
  const [, setRevision] = useState(0);
  const refresh = useCallback(() => setRevision((r) => r + 1), []);
  const buffer = useRef('');
  const editorRef = useRef<EditorState>(EMPTY_EDITOR);
  const busyRef = useRef(false);
  const queueRef = useRef<string[]>([]);
  // Start of the current stretch of work; queued inputs continue it, so the elapsed time accumulates.
  const workSinceRef = useRef<number | null>(null);
  const selectedRef = useRef(0);
  // Editor text for which the popup was dismissed with Esc.
  const dismissedRef = useRef<string | null>(null);
  const history = useRef(new InputHistory());
  const transcript = useRef(new TranscriptRows());
  // Scrolling: follow the end, or stay at an absolute top row while reading older output.
  const scrollRef = useRef({ follow: true, top: 0 });
  const screenRef = useRef<ScreenMap>({ viewHeight: 1, total: 0, popupTop: -1, popup: null });
  // Approval question waiting for an answer, and the highlighted choice.
  const [approval, setApproval] = useState<PendingApproval | null>(null);
  const [approvalSelected, setApprovalSelected] = useState(0);
  const approvalRef = useRef<{ pending: PendingApproval | null; selected: number }>({
    pending: null,
    selected: 0,
  });
  // Tool details (result previews) shown under tool lines; toggled with Ctrl+O.
  const [expanded, setExpanded] = useState(false);
  // Transcript line of each running tool call, updated when its result arrives.
  const toolLines = useRef(new Map<string, { id: number; label: string }>());

  const push = useCallback((kind: LineKind, text: string) => {
    const id = nextId.current++;
    setLines((prev) => [...prev, { id, kind, text }]);
    return id;
  }, []);

  const updateLine = useCallback((id: number, text: string, detail?: string) => {
    setLines((prev) =>
      prev.map((l) => (l.id === id ? { ...l, text, ...(detail ? { detail } : {}) } : l)),
    );
  }, []);

  const selectApproval = useCallback((index: number) => {
    approvalRef.current.selected = index;
    setApprovalSelected(index);
  }, []);

  useEffect(() => {
    const port = props.approvals;
    if (!port) return undefined;
    return port.subscribe((pending) => {
      approvalRef.current = { pending, selected: 0 };
      setApproval(pending);
      setApprovalSelected(0);
      if (pending) {
        setActivity((a) =>
          a.phase === 'idle'
            ? a
            : { phase: 'approval', since: a.since, verb: a.verb, tool: pending.request.tool },
        );
      }
    });
  }, [props.approvals]);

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

  const scrollToEnd = useCallback(() => {
    scrollRef.current = { follow: true, top: 0 };
  }, []);

  const scrollBy = useCallback(
    (delta: number) => {
      const { total, viewHeight } = screenRef.current;
      const maxTop = Math.max(0, total - viewHeight);
      const current = scrollRef.current.follow ? maxTop : scrollRef.current.top;
      const next = Math.min(maxTop, Math.max(0, current + delta));
      scrollRef.current = next >= maxTop ? { follow: true, top: 0 } : { follow: false, top: next };
      refresh();
    },
    [refresh],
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
        const verb =
          THINKING_VERBS[Math.floor(Math.random() * THINKING_VERBS.length)] ?? '생각하는 중';
        setActivity({ phase: 'thinking', since: workSinceRef.current ?? Date.now(), verb });
      }),
      events.on('assistant_delta', (e) => {
        if (buffer.current === '' && e.delta !== '') {
          setActivity((a) => (a.phase === 'idle' ? a : { ...a, phase: 'writing' }));
        }
        buffer.current += e.delta;
      }),
      events.on('assistant_message', (e) => {
        buffer.current = '';
        setStreaming('');
        if (e.text.trim() !== '') push('assistant', e.text.trimEnd());
      }),
      events.on('tool_call', (e) => {
        setActivity((a) =>
          a.phase === 'idle'
            ? a
            : { phase: 'tool', since: a.since, verb: a.verb, tool: e.toolName },
        );
        const label = e.summary ? `${e.toolName} ${e.summary}` : e.toolName;
        // The activity line says whether it is waiting for approval or running.
        toolLines.current.set(e.callId, { id: push('tool', `⚙ ${label}`), label });
      }),
      events.on('tool_result', (e) => {
        setActivity((a) =>
          a.phase === 'idle' ? a : { phase: 'thinking', since: a.since, verb: a.verb },
        );
        const line = toolLines.current.get(e.callId);
        const label = line?.label ?? e.toolName;
        const masked = e.masked > 0 ? ` · 비밀값 ${e.masked}개 가림` : '';
        const text = e.ok
          ? `✓ ${label} (${e.summary}${masked})`
          : `✗ ${label} (${e.summary}${e.detail ? `: ${e.detail}` : ''})`;
        if (line) updateLine(line.id, text, e.ok ? e.detail : undefined);
        else push('tool', text);
        toolLines.current.delete(e.callId);
      }),
      events.on('tool_denied', (e) => {
        setActivity((a) =>
          a.phase === 'idle' ? a : { phase: 'thinking', since: a.since, verb: a.verb },
        );
        const line = toolLines.current.get(e.callId);
        const text = `⛔ ${line?.label ?? e.toolName} 거부됨: ${deniedText(e.reason)}`;
        if (line) updateLine(line.id, text);
        else push('tool', text);
        toolLines.current.delete(e.callId);
      }),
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
        setActivity({ phase: 'idle' });
        if (e.status === 'completed' && e.usage && e.usage.completionTokens > 0) {
          push('info', `  ${e.iterations}회 반복 · 출력 ${e.usage.completionTokens} 토큰`);
        }
      }),
    ];
    return () => {
      for (const off of offs) off();
    };
  }, [events, push, updateLine]);

  // Throttle re-renders while streaming instead of rendering every delta.
  useEffect(() => {
    if (!busy) return undefined;
    const timer = setInterval(() => setStreaming(buffer.current), flushMs);
    return () => clearInterval(timer);
  }, [busy, flushMs]);

  // Animate the activity indicator (and its elapsed seconds) while a turn runs.
  useEffect(() => {
    if (activity.phase === 'idle') return undefined;
    const timer = setInterval(() => setFrame((f) => f + 1), activityFrameMs);
    return () => clearInterval(timer);
  }, [activity.phase, activityFrameMs]);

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
        scrollToEnd();
      },
    }),
    [agent, sessions, models, modelChoices, props.statusLines, scrollToEnd],
  );

  /**
   * Runs one input (command or message); when it finishes, the next queued
   * input runs. Inputs typed during a turn wait in the queue.
   */
  const run = useCallback(
    (text: string, continued = false) => {
      const next = (): void => {
        const [head, ...rest] = queueRef.current;
        if (head === undefined) {
          workSinceRef.current = null;
          return;
        }
        setQueued(rest);
        run(head, true);
      };
      if (!continued || workSinceRef.current === null) workSinceRef.current = Date.now();
      scrollToEnd();
      const parsed = parseSlash(text);
      if (parsed) {
        void commands.dispatch(parsed, context, commandIo).finally(() => {
          refresh();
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
        refresh();
        next();
      });
    },
    [active, agent, commandIo, commands, context, push, refresh, scrollToEnd, setQueued],
  );

  const submit = useCallback(() => {
    const text = editorRef.current.text;
    if (text.trim() === '') return;
    const parsed = parseSlash(text);
    // A command with choices and no argument opens its selectable list instead of printing one.
    if (parsed && parsed.args === '' && commands.find(parsed.name)?.complete) {
      edit(setText(`/${commands.find(parsed.name)?.name ?? parsed.name} `));
      return;
    }
    history.current.push(text);
    edit(EMPTY_EDITOR);
    if (busyRef.current) {
      if (parsed?.name === 'exit' || parsed?.name === 'quit') {
        active.controller?.abort();
        exit();
        return;
      }
      setQueued([...queueRef.current, text]);
      return;
    }
    run(text);
  }, [active, commands, edit, exit, run, setQueued]);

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
    refresh();
  }, [agent, push, refresh]);

  /** The popup for the current editor text, or null when hidden. */
  const currentPopup = useCallback((): SlashPopup | null => {
    const text = editorRef.current.text;
    if (dismissedRef.current === text) return null;
    return slashPopup(commands, text, selectedRef.current, context);
  }, [commands, context]);

  /** Runs (or, for a required argument or a list of choices, fills) a popup item. */
  const activate = useCallback(
    (item: PopupItem) => {
      if (item.run === null) edit(setText(item.fill));
      else {
        edit(setText(item.run));
        submit();
      }
    },
    [edit, submit],
  );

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
          activate(item);
          return true;
        case 'escape':
          dismissedRef.current = editorRef.current.text;
          refresh();
          return true;
        default:
          return false;
      }
    },
    [activate, edit, refresh, select],
  );

  /**
   * Keys while an approval question is open: they answer it, nothing else.
   * Ctrl+C still cancels the turn (which refuses the pending call).
   */
  const handleApprovalKey = useCallback(
    (key: Key, pending: PendingApproval) => {
      const choices = approvalChoices(pending.request);
      const selectedChoice = approvalRef.current.selected;
      switch (key.type) {
        case 'move':
          if (key.to === 'up' || key.to === 'down') {
            const delta = key.to === 'up' ? -1 : 1;
            selectApproval((selectedChoice + delta + choices.length) % choices.length);
          }
          return;
        case 'enter':
          pending.answer(choices[selectedChoice]?.answer ?? { approved: false });
          return;
        case 'escape':
          pending.answer({ approved: false });
          return;
        case 'text': {
          const k = key.text.toLowerCase();
          const byKey = choices.find((c) => c.key === k);
          if (byKey) pending.answer(byKey.answer);
          else if (k === 'y') pending.answer({ approved: true, scope: 'once' });
          else if (k === 'n') pending.answer({ approved: false });
          return;
        }
        case 'ctrl':
          if (key.key === 'c') cancel();
          return;
        default:
          return;
      }
    },
    [cancel, selectApproval],
  );

  /** Mouse: wheel scrolls the conversation, a click on a popup item runs it. */
  const handleMouse = useCallback(
    (key: Extract<Key, { type: 'mouse' }>) => {
      if (key.action === 'wheel-up') {
        scrollBy(-WHEEL_ROWS);
        return;
      }
      if (key.action === 'wheel-down') {
        scrollBy(WHEEL_ROWS);
        return;
      }
      if (key.action !== 'press') return;
      const pending = approvalRef.current.pending;
      if (pending) {
        // Row 0 is the heading; the choices follow.
        const index = key.y - 1 - screenRef.current.popupTop - 1;
        const choice = approvalChoices(pending.request)[index];
        if (choice) pending.answer(choice.answer);
        return;
      }
      const { popup, popupTop } = screenRef.current;
      if (!popup || popupTop < 0) return;
      let row = popupTop;
      const y = key.y - 1; // 0-based screen row
      for (const [i, item] of popup.visible.entries()) {
        const height = item.detail ? 2 : 1;
        if (y >= row && y < row + height) {
          select(popup.offset + i);
          activate(item);
          return;
        }
        row += height;
      }
    },
    [activate, scrollBy, select],
  );

  const handleKey = useCallback(
    (key: Key) => {
      if (key.type === 'mouse') {
        handleMouse(key);
        return;
      }
      if (key.type === 'page') {
        const step = Math.max(1, screenRef.current.viewHeight - 2);
        scrollBy(key.direction === 'up' ? -step : step);
        return;
      }
      if (approvalRef.current.pending) {
        handleApprovalKey(key, approvalRef.current.pending);
        return;
      }
      if (key.type === 'ctrl' && key.key === 'o') {
        setExpanded((e) => !e);
        return;
      }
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
    [
      cancel,
      currentPopup,
      cycleMode,
      edit,
      exit,
      handleApprovalKey,
      handleMouse,
      handlePopupKey,
      scrollBy,
      submit,
    ],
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
    stdout.on('resize', refresh);
    return () => {
      stdout.off('resize', refresh);
    };
  }, [stdout, refresh]);

  // ---- Layout: the whole screen, top to bottom ----
  const columns = stdout.columns > 0 ? stdout.columns : 80;
  const rows = stdout.rows > 0 ? stdout.rows : 24;
  // Ink redraws the whole screen on every update once its output reaches the
  // terminal height, so the app uses one row less than the screen.
  const height = Math.max(6, rows - 1);
  const banner = bannerRows(props.banner, columns);

  const all = transcript.current.build(lines, columns, banner, expanded);
  const streamingNow = busy ? streaming : '';
  if (streamingNow !== '') {
    all.push(
      ...lineRows(
        { id: STREAM_LINE_ID, kind: 'assistant', text: streamingNow },
        lines.length,
        columns,
        banner,
      ),
    );
  }

  // While an approval question is open it takes the popup's place.
  const popup =
    approval || dismissedRef.current === editor.text
      ? null
      : slashPopup(commands, editor.text, selected, context);
  const queued = queueRows(queue, columns);
  const activityLine = activityText(activity, Date.now());
  const activityRows = activityLine === '' ? 0 : 1;
  const popupRows = approval ? APPROVAL_ROWS : popupRowCount(popup);
  // The popup is not counted here: it covers the bottom of the conversation
  // instead of scrolling it, so opening the list does not move the text.
  const bottomRows = queued.length + activityRows + 1 + editorRows(editor, columns) + 1;
  let viewHeight = Math.max(1, height - bottomRows);
  const scroll = scrollRef.current;
  let view = viewport(all, viewHeight, scroll.follow, scroll.top);
  // Pin the prompt the visible answer belongs to when it has scrolled off the top.
  let header: string[] = [];
  const sticky = stickyPrompt(all, lines, view.top);
  if (sticky) {
    const candidate = stickyRows(sticky, columns);
    const shorter = viewport(
      all,
      Math.max(1, viewHeight - candidate.length),
      scroll.follow,
      scroll.top,
    );
    // Keep the header only if, with the smaller window, the prompt is still out of view.
    if (stickyPrompt(all, lines, shorter.top)) {
      header = candidate;
      viewHeight = Math.max(1, viewHeight - header.length);
      view = shorter;
    }
  }
  const shownHeight = Math.max(0, viewHeight - popupRows);
  const shownRows = view.rows.slice(0, shownHeight);
  const blankRows = Math.max(0, shownHeight - shownRows.length);
  const popupTop = header.length + shownHeight + queued.length + activityRows;
  screenRef.current = {
    viewHeight,
    total: all.length,
    popupTop: popup || approval ? popupTop : -1,
    popup,
  };

  // Put the real terminal cursor where the editor cursor is, so the IME
  // composition window and text appear in place.
  setCursorPosition(editorCursorPosition(editor, columns, popupTop + popupRows + 1));

  const popupHint = approval
    ? '↑↓ 선택 · Enter 확인 · 1/2/3 · 클릭 · Esc 거부'
    : popup
      ? `↑↓ 선택 · Enter ${popup.kind === 'argument' ? '선택' : '실행'} · 클릭 · Tab 완성 · Esc 닫기   (${popup.selected + 1}/${popup.items.length})`
      : null;
  const modeName = MODE_LABEL[agent.mode].split(' ')[0] ?? agent.mode;
  // Mode and model get their own colors; the model name is cut so the line never wraps.
  const modelText = truncateToWidth(
    agent.model,
    Math.max(4, columns - 1 - textWidth(modeName) - 40),
  );
  const hasDetails = lines.some((l) => l.detail);
  const scrollHint =
    view.below > 0
      ? `  ↓ 아래 ${view.below}줄 · PgDn/휠로 내려가기`
      : `  /status${hasDetails ? ` · Ctrl+O 도구 상세 ${expanded ? '접기' : '펼치기'}` : ''}`;
  const pulse = frame % 2 === 0;

  return (
    <Box flexDirection="column" height={height}>
      {header.map((text, i) => (
        <Text key={`sticky-${i}`} backgroundColor="gray" color="white" wrap="truncate">
          {text}
        </Text>
      ))}
      {shownRows.map((row) => (
        <RowView key={row.key} row={row} columns={columns} />
      ))}
      {blankRows > 0 ? <Box height={blankRows} /> : null}
      {queued.map((q, i) => (
        <Text key={`queue-${i}`} color="yellow" dimColor wrap="truncate">
          {q}
        </Text>
      ))}
      {/* What Blackbear is doing right now, just above the input. */}
      {activityLine !== '' ? (
        <Text wrap="truncate">
          <Text color="cyan" bold={pulse} dimColor={!pulse}>
            {`${ACTIVITY_FRAMES[frame % ACTIVITY_FRAMES.length] ?? '✦'} `}
          </Text>
          <Text color="cyan">{truncateToWidth(activityLine, Math.max(1, columns - 3))}</Text>
        </Text>
      ) : null}
      {/* The list opens upward over the conversation; the separator and input stay put. */}
      {approval ? (
        <ApprovalView pending={approval} selected={approvalSelected} columns={columns} />
      ) : null}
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
          {view.below > 0 ? (
            <Text color="yellow">{scrollHint}</Text>
          ) : (
            <Text dimColor>{scrollHint}</Text>
          )}
        </Text>
      )}
    </Box>
  );
}
