// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Box, Text, useApp, useCursor, useStdout } from 'ink';
import { APPROVAL_DENY_TEXT, MODE_LABEL, TOOL_REASON_TEXT, isResearch } from '@blackbear/policy';
import { estimateTextTokens } from '@blackbear/core';
import type {
  Agent,
  ContextUsage,
  EventDispatcher,
  ToolDeniedReason,
  TurnStatus,
} from '@blackbear/core';
import { attachmentBlock } from '@blackbear/tools';
import type { AgentMode } from '@blackbear/policy';
import type { ChatMessage, ImageAttachment } from '@blackbear/providers';
import { AlertCenter } from './alerts.js';
import type { FooterLine } from './footer.js';
import { TITLE_APPROVAL_MARK, TITLE_IDLE_MARK, TITLE_SPINNER } from './title.js';
import type { TitlePort } from './title.js';
import type { Alert } from './alerts.js';
import { approvalChoices } from './approvals.js';
import type { PendingApproval, PromptApprovals } from './approvals.js';
import { questionChoices, questionLayout } from './questions.js';
import type {
  PendingQuestion,
  PromptQuestions,
  QuestionChoice,
  QuestionLayout,
} from './questions.js';
import { bannerRows } from './banner.js';
import { diffRows, sanitizeForScreen } from './diff-view.js';
import type { DiffTone } from './diff-view.js';
import type { BannerInfo } from './banner.js';
import { builtinCommands, taskStatusText } from './builtin-commands.js';
import type {
  TaskPort,
  AppContext,
  ModelChoice,
  ModelPort,
  ConfigPort,
  SandboxPort,
  TerminalSetupPort,
  MaintenancePort,
  McpPort,
  SkillSourcePort,
  EffortPort,
  DiagramPort,
  ServerPort,
  SessionPort,
} from './builtin-commands.js';
import { parseSlash, runsWhileBusy } from './commands.js';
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
import {
  SESSION_BROWSER_LIMIT,
  browserPage,
  browserRows,
  filteredSessions,
  moveBrowser,
} from './session-browser.js';
import type { BrowserRow, BrowserTone, SessionBrowserState } from './session-browser.js';
import {
  editedLevels,
  effortEditorRows,
  moveEffortEditor,
  openEffortEditor,
  toggleEffortEditor,
} from './effort-editor.js';
import type { EffortEditorState, EffortEditorTone } from './effort-editor.js';
import { changedKeys, formKey, formLayout, formValues, openForm } from './form.js';
import type { FormState, FormTone } from './form.js';
import {
  isEmptySelection,
  rowPlainText,
  selectedColumns,
  selectionText,
  splitColumns,
} from './selection.js';
import type { Selection } from './selection.js';
import { effortSummary } from './builtin-commands.js';
import {
  GUTTER,
  TranscriptRows,
  USER_PREFIX,
  lineRows,
  stickyPrompt,
  viewport,
} from './transcript.js';
import type { DisplayRow, Line, LineKind, TableRow } from './transcript.js';
import { compactCount, padToWidth, textWidth, truncateToWidth } from './width.js';
import type { Key } from './keys.js';
import type { KeySource } from './key-source.js';

/** Alt+V result: images, text files (read by Blackbear, sent with the message) and notes to show. */
export interface PastedItems {
  images: ImageAttachment[];
  files: { path: string; text: string }[];
  notes: string[];
}

/** Reads the system clipboard (Alt+V). */
export interface ClipboardPort {
  /** Base64 PNG, or null when the clipboard holds no image. */
  /** What the clipboard held, already checked and read; null when it held nothing usable. */
  read(): Promise<PastedItems | null>;
  /** Puts text on the system clipboard (copying a selection, /copy). */
  write?(text: string): Promise<void>;
}

/** Largest pasted image (base64 characters, about 7.5MB of PNG). */
export const MAX_IMAGE_BASE64 = 10_000_000;

/** Marker put into the input for pasted image `n`. */
export const imageMarker = (n: number): string => `[이미지 ${n}]`;

/** Pasted text of this many lines or more shows as a marker in the input. */
export const PASTE_FOLD_LINES = 3;
/** Marker put into the input for pasted text `n` of `lines` lines; the text goes in its place when sent. */
export const pasteMarker = (n: number, lines: number): string => `[${lines}줄 입력 #${n}]`;

/** Marker put into the input for a pasted text file; its content goes with the message. */
export const fileMarker = (path: string): string => `[파일: ${path}]`;

/** Text for the right end of the line above the input; it may arrive later. */
export interface NoticePort {
  current(): string | null;
  subscribe(listener: () => void): () => void;
}

/** A NoticePort holding one value. */
export function noticeStore(): NoticePort & { set(text: string | null): void } {
  let text: string | null = null;
  const listeners = new Set<() => void>();
  return {
    current: () => text,
    set: (next) => {
      text = next;
      for (const l of listeners) l();
    },
    subscribe: (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
  };
}

export interface ActiveTurn {
  controller: AbortController | null;
}

export interface AppProps {
  agent: Agent;
  events: EventDispatcher;
  banner: BannerInfo;
  /** Rows for /status (server, limits, policy, project files). */
  statusRows: () => readonly TableRow[];
  /** Shared with the process signal handlers so SIGTERM can cancel the running turn. */
  active: ActiveTurn;
  keys: KeySource;
  sessions: SessionPort | null;
  models: ModelPort;
  /** Saved LLM server connections (`/server`); null where switching servers is not offered. */
  servers?: ServerPort | null;
  /** Effort levels per model (`/effort edit`); null where nothing is saved. */
  efforts?: EffortPort | null;
  /** Mermaid in the browser (`/diagram`); null where it cannot be opened. */
  diagram?: DiagramPort | null;
  /** Command execution settings (`/sandbox`). */
  sandbox?: SandboxPort | null;
  /** Shift+Enter setup of the terminal (`/terminal-setup`). */
  terminalSetup?: TerminalSetupPort | null;
  /** MCP servers of the session (`/mcp`, ADR 0035, 0037). */
  mcp?: McpPort | null;
  /** Skills from an address (`/skill add`, ADR 0038). */
  skillSources?: SkillSourcePort | null;
  /** Running in personal mode (ADR 0033): shown on the status line. */
  personal?: boolean;
  /** Personal mode and backups (`/personal`, `/backup`, `/restore`). */
  maintenance?: MaintenancePort | null;
  /** Background tasks (`/task`, ADR 0025); null where they are not offered. */
  tasks?: TaskPort | null;
  /** User settings and the admin policy (`/config`). */
  config?: ConfigPort | null;
  /** Clipboard images for Alt+V; null where it is not supported. */
  clipboard?: ClipboardPort | null;
  /** Saves the start mode (`/mode default`). */
  saveMode?: ((mode: AgentMode) => void) | null;
  /** Conversation restored with --resume/--continue, shown at start. */
  initialMessages?: readonly ChatMessage[];
  /** Guidance shown under the banner at start (e.g. no LLM server yet). */
  startNotes?: readonly string[];
  /** A short notice at the right end of the line above the input (e.g. a new version). */
  notice?: NoticePort | null;
  commands?: CommandRegistry<AppContext>;
  /** Interval for flushing streamed text to the screen. */
  flushMs?: number;
  /** Interval of the activity indicator animation. */
  activityFrameMs?: number;
  /** Approval questions from the agent; without it the agent refuses "ask" calls itself. */
  approvals?: PromptApprovals;
  /** ask_user questions from the model (ADR 0019); without it the tool is not offered. */
  questions?: PromptQuestions;
  /** Alerts shown at the right end of the status line (/alerts lists them). */
  alerts?: AlertCenter;
  /** Working folder shown in the status line. */
  workspace?: string;
  /** Render answers as Markdown (`ui.markdown`); /markdown switches it. */
  markdown?: boolean;
  /**
   * The screen's last row (see footer.ts). Given by the terminal front end;
   * without it the guidance row is part of the frame (tests, plain output).
   */
  footer?: FooterLine;
  /** Terminal title, animated while Blackbear works (`ui.terminalTitle`). */
  title?: TitlePort;
  /** Interval of the title spinner. */
  titleFrameMs?: number;
  /** Interval of the light sweeping over the activity label. */
  shimmerFrameMs?: number;
}

const APP_NAME = 'Blackbear';

/** Why a sub-agent stopped (delegate_tasks, ADR 0024). */
const SUBAGENT_STATUS_TEXT: Partial<Record<TurnStatus, string>> = {
  cancelled: '취소',
  timeout: '시간 초과',
  max_iterations: '호출 한도',
  stuck: '진전 없음',
  error: '오류',
};

const ESC_CHAR = String.fromCharCode(27);
/** Background of the user's own input rows (dark gray, readable with white text). */
const USER_BACKGROUND = '#3a3a3a';
const dimText = (text: string): string => `${ESC_CHAR}[2m${text}${ESC_CHAR}[22m`;
const yellowText = (text: string): string => `${ESC_CHAR}[33m${text}${ESC_CHAR}[39m`;

const RESTORE_SHOWN = 20;
const ALERTS_SHOWN = 8;
/** Guidance under the status line (the input line itself stays empty; see EditorView). */
const KEY_HINTS =
  'Enter 전송 · / 명령 · ? 단축키 · Ctrl+O 도구 결과 · F2 알림 · Ctrl+R 세션 · 휠/PgUp 스크롤';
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
/** run_command rows shown while details are collapsed: the exit line and 3 output rows. */
export const COMMAND_PEEK_ROWS = 4;
/**
 * The mark of a tool line: a green check that blinks (shown, hidden) while the
 * tool runs and stays when it is done; a failure turns it into a red ✗.
 */
export const TOOL_ICON = '✓';
const ACTIVITY_FRAMES = ['✦', '✧'] as const;

type Activity =
  | { phase: 'idle' }
  | { phase: 'thinking' | 'writing'; verb: string }
  | { phase: 'tool' | 'approval' | 'question'; verb: string; tool: string };

/** The line above the input: a rule, with the notice (if any) at its right end. */
function noticeLine(notice: string | null, columns: number): React.JSX.Element {
  const text = notice ? truncateToWidth(notice, Math.max(0, columns - 6)) : '';
  if (text === '') return <Text dimColor>{'─'.repeat(columns)}</Text>;
  const rule = Math.max(0, columns - textWidth(text) - 3);
  return (
    <Text wrap="truncate">
      <Text dimColor>{'─'.repeat(rule)} </Text>
      <Text color="cyan">{text}</Text>
      <Text dimColor> ─</Text>
    </Text>
  );
}

/** "12초", "3분 05초", "1시간 02분". */
export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const two = (n: number): string => String(n).padStart(2, '0');
  if (h > 0) return `${h}시간 ${two(m)}분`;
  if (m > 0) return `${m}분 ${two(s)}초`;
  return `${s}초`;
}

/** Context fill level (percent) from which the user is told to /compact. */
export const CONTEXT_NOTICE_PERCENT = 80;

/** Shown after the mode while web search is on (a wide emoji: 2 columns). */
export const WEB_MARK = String.fromCodePoint(0x1f310);

/** The blank row and the activity line above the input. */
const ACTIVITY_BLOCK_ROWS = 2;

/** Status line color of each mode: blue plans, green asks, yellow edits alone, red runs alone. */
const MODE_COLOR = {
  research: 'cyan',
  plan: 'blue',
  manual: 'green',
  'auto-edit': 'yellow',
  auto: 'red',
} as const;

/** Context share above which the status line warns (yellow), and where it is nearly full (red). */
const CONTEXT_WARN = 70;
const CONTEXT_FULL = 90;

/**
 * Status line text for the context fill level, e.g. "context 21% (3.4K/16.4K)".
 * Without a known context window the character budget is used and only the share is shown.
 */
export function contextStatus(usage: ContextUsage): {
  text: string;
  level: 'ok' | 'warn' | 'full';
} {
  const percent = usage.limit > 0 ? Math.round((usage.used / usage.limit) * 100) : 0;
  const text =
    usage.unit === 'tokens'
      ? `context ${percent}% (${compactCount(usage.used)}/${compactCount(usage.limit)})`
      : `context ${percent}%`;
  const level = percent >= CONTEXT_FULL ? 'full' : percent >= CONTEXT_WARN ? 'warn' : 'ok';
  return { text, level };
}

/** "14:32:05" (24-hour clock, local time). */
export function clockTime(at: Date): string {
  const two = (n: number): string => String(n).padStart(2, '0');
  return `${two(at.getHours())}:${two(at.getMinutes())}:${two(at.getSeconds())}`;
}

/**
 * The line above the input, always shown. `workMs` is the time Blackbear has
 * spent working in this run, summed over all turns (it does not restart per message).
 * While idle it also says when the last piece of work finished.
 */
function activityText(
  activity: Activity,
  workMs: number,
  lastDone: Date | null,
): { label: string; detail: string } {
  const work = `누적 작업 ${formatDuration(workMs)}`;
  switch (activity.phase) {
    case 'idle':
      return {
        label: '대기 중',
        detail: ` · ${work}${lastDone ? ` · 마지막 작업 완료 ${clockTime(lastDone)}` : ''}`,
      };
    case 'approval':
      return {
        label: `승인 기다리는 중: ${activity.tool}`,
        detail: ` (${work} · 1/2/3 · Esc 거부)`,
      };
    case 'question':
      return {
        label: '질문에 답 기다리는 중',
        detail: ` (${work} · ↑↓·숫자 선택 · Esc 답하지 않기)`,
      };
    case 'thinking':
      return {
        label: `${activity.verb}…`,
        detail: ` (${work} · Esc 취소 · 입력 후 Enter는 대기열에 추가)`,
      };
    case 'writing':
      return {
        label: '답변 쓰는 중…',
        detail: ` (${work} · Esc 취소 · 입력 후 Enter는 대기열에 추가)`,
      };
    case 'tool':
      return { label: `도구 실행 중: ${activity.tool}…`, detail: ` (${work} · Esc 취소)` };
  }
}

/** Characters lit at once by the shimmer, and blank steps before it starts over. */
const SHIMMER_WIDTH = 3;
const SHIMMER_PAUSE = 4;

/**
 * The activity label with a light sweeping across it: a few characters at a
 * time are drawn brighter, moving left to right while Blackbear works.
 */
function ShimmerText({ text, step }: { text: string; step: number }) {
  const chars = Array.from(text);
  const center = step % (chars.length + SHIMMER_WIDTH + SHIMMER_PAUSE);
  const from = Math.max(0, center - SHIMMER_WIDTH + 1);
  const to = Math.min(chars.length, center + 1);
  return (
    <>
      <Text color="cyan">{chars.slice(0, from).join('')}</Text>
      {to > from ? (
        <Text color="cyanBright" bold>
          {chars.slice(from, to).join('')}
        </Text>
      ) : null}
      <Text color="cyan">{chars.slice(Math.max(from, to)).join('')}</Text>
    </>
  );
}

/**
 * One transcript row. Every row must be exactly one terminal row high: Ink
 * gives an empty <Text> no height at all, which made the frame one row
 * shorter than planned and put the cursor (and the IME composition) one row
 * too low. Empty rows are therefore drawn as a single space.
 */
function RowView({ row, columns }: { row: DisplayRow; columns: number }) {
  const max = Math.max(1, columns);
  switch (row.tone) {
    case 'banner':
      if (!row.art && !row.text) return <Text> </Text>;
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
      // A full-width dark gray band sets the user's input apart from replies.
      return (
        <Text wrap="truncate" backgroundColor={USER_BACKGROUND}>
          <Text color="green" bold>
            {row.gutter}
          </Text>
          {padToWidth(row.text, Math.max(0, max - textWidth(row.gutter)))}
        </Text>
      );
    case 'assistant':
      return (
        <Text wrap="truncate">
          <Text color="cyan" bold>
            {row.gutter}
          </Text>
          {row.text}
        </Text>
      );
    case 'tool':
      // The mark in its own color: a green check (blinking while the tool runs), a red ✗.
      if (row.text.startsWith(TOOL_ICON) || row.text.startsWith('✗')) {
        const failed = row.text.startsWith('✗');
        const hidden = row.pulse === 'dim';
        return (
          <Text wrap="truncate" color="yellow">
            {row.gutter}
            <Text color={failed ? 'red' : 'green'} bold>
              {hidden ? ' ' : row.text.slice(0, 1)}
            </Text>
            {row.text.slice(1)}
          </Text>
        );
      }
      return (
        <Text wrap="truncate" color="yellow">
          {row.gutter + row.text}
        </Text>
      );
    case 'detail':
      return (
        <Text wrap="truncate" dimColor>
          {truncateToWidth(row.gutter + row.text, max) || ' '}
        </Text>
      );
    case 'added':
    case 'removed':
    case 'hunk':
      return (
        <Text wrap="truncate">
          {row.gutter}
          <Text {...DIFF_STYLE[row.tone]}>{row.text || ' '}</Text>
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
          {truncateToWidth(row.gutter + row.text, max) || ' '}
        </Text>
      );
    case 'tableTitle':
      return (
        <Text wrap="truncate" bold>
          {row.gutter + row.text}
        </Text>
      );
    case 'tableRule':
      return (
        <Text wrap="truncate" dimColor>
          {row.gutter + row.text}
        </Text>
      );
    case 'tableRow':
      return (
        <Text wrap="truncate">
          {row.gutter}
          <Text color="cyanBright" bold>
            {row.label ?? ''}
          </Text>
          <Text dimColor> │ </Text>
          {row.text}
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

const BROWSER_STYLE: Record<BrowserTone, { color?: string; dimColor?: boolean; bold?: boolean }> = {
  title: { color: 'cyanBright', bold: true },
  rule: { dimColor: true },
  item: {},
  selected: { color: 'cyan', bold: true },
  detail: { dimColor: true },
  empty: { dimColor: true },
};

const FORM_STYLE: Record<FormTone, { color?: string; dimColor?: boolean; bold?: boolean }> = {
  blank: {},
  border: { color: 'cyan' },
  title: { color: 'cyanBright', bold: true },
  intro: { dimColor: true },
  label: {},
  focused: { color: 'cyan', bold: true },
  help: { dimColor: true },
  error: { color: 'red', bold: true },
  button: {},
  'button-focused': { color: 'cyan', bold: true },
  busy: { color: 'yellow' },
};

const EFFORT_STYLE: Record<
  EffortEditorTone,
  { color?: string; dimColor?: boolean; bold?: boolean }
> = {
  title: { color: 'cyanBright', bold: true },
  item: {},
  selected: { color: 'cyan', bold: true },
  note: { dimColor: true },
};

const DIFF_STYLE: Record<DiffTone, { color?: string; dimColor?: boolean }> = {
  added: { color: 'green' },
  removed: { color: 'red' },
  hunk: { color: 'cyan', dimColor: true },
  context: { dimColor: true },
};

/** Fewest diff rows shown, even on a short screen. */
const APPROVAL_MIN_DIFF_ROWS = 3;

export interface ApprovalLayout {
  /** Diff rows visible at once. */
  diffShown: number;
  /** Diff rows in total. */
  diffTotal: number;
  /** A row saying which part of a long diff is shown. */
  scrollRow: boolean;
  /** Rows of the whole question. */
  total: number;
  /** Row of the first choice, counted from the heading. */
  choicesTop: number;
}

/** Rows shown under the heading of an approval question: a diff, or details such as a commit. */
function approvalBody(request: PendingApproval['request']): readonly string[] {
  return request.preview?.lines ?? request.details?.lines ?? [];
}

/** How a question with a change preview fits into `maxRows` (the conversation area). */
export function approvalLayout(pending: PendingApproval, maxRows: number): ApprovalLayout {
  const diffTotal = approvalBody(pending.request).length;
  // The heading and one row per choice (commands have no "for this session" choice).
  const choiceRows = 1 + approvalChoices(pending.request).length;
  if (diffTotal === 0) {
    return { diffShown: 0, diffTotal, scrollRow: false, total: choiceRows, choicesTop: 1 };
  }
  const room = Math.max(APPROVAL_MIN_DIFF_ROWS, maxRows - choiceRows);
  const scrollRow = diffTotal > room;
  const diffShown = scrollRow ? Math.max(APPROVAL_MIN_DIFF_ROWS, room - 1) : diffTotal;
  const extra = diffShown + (scrollRow ? 1 : 0);
  return { diffShown, diffTotal, scrollRow, total: choiceRows + extra, choicesTop: 1 + extra };
}

function ApprovalView({
  pending,
  selected,
  columns,
  layout,
  offset,
}: {
  pending: PendingApproval;
  selected: number;
  columns: number;
  layout: ApprovalLayout;
  offset: number;
}) {
  const max = Math.max(1, columns - 1);
  const { tool, summary, preview, details } = pending.request;
  const heading = preview
    ? `? 파일 ${preview.created ? '만들기' : '수정'} 승인: ${sanitizeForScreen(preview.path)} (+${preview.added} -${preview.removed})`
    : details
      ? `? ${sanitizeForScreen(details.title)}`
      : `? 도구 실행 승인: ${tool}${summary ? ` · ${summary}` : ''}`;
  const window = approvalBody(pending.request).slice(offset, offset + layout.diffShown);
  // Details are plain text (a commit message, file list); only diffs get colors.
  const rows = preview
    ? diffRows(window, max - 2)
    : window.map((line) => ({
        text: truncateToWidth(sanitizeForScreen(line), max - 2),
        tone: 'plain' as const,
      }));
  return (
    <Box flexDirection="column">
      <Text color="yellow" bold wrap="truncate">
        {truncateToWidth(heading, max)}
      </Text>
      {rows.map((row, i) => (
        <Text key={`diff-${offset + i}`} wrap="truncate">
          {'  '}
          <Text {...(row.tone === 'plain' ? {} : DIFF_STYLE[row.tone])}>{row.text || ' '}</Text>
        </Text>
      ))}
      {layout.scrollRow ? (
        <Text dimColor wrap="truncate">
          {truncateToWidth(
            `  ↕ ${offset + 1}-${offset + layout.diffShown} / ${layout.diffTotal}줄 · 휠·PgUp/PgDn 스크롤`,
            max,
          )}
        </Text>
      ) : null}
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

/** The model's question (ask_user): heading, the question, then the choices. */
function QuestionView({
  pending,
  selected,
  columns,
  layout,
}: {
  pending: PendingQuestion;
  selected: number;
  columns: number;
  layout: QuestionLayout;
}) {
  const max = Math.max(1, columns - 1);
  return (
    <Box flexDirection="column">
      <Text color="yellow" bold wrap="truncate">
        {truncateToWidth('? 흑곰의 질문', max)}
      </Text>
      {layout.body.map((row, i) => (
        <Text key={`question-${i}`} wrap="truncate">
          {`  ${row || ' '}`}
        </Text>
      ))}
      {questionChoices(pending.question).map((choice, i) => (
        <Text
          key={choice.key}
          color={i === selected ? 'cyan' : undefined}
          dimColor={i !== selected}
          wrap="truncate"
        >
          {truncateToWidth(
            `${i === selected ? '› ' : '  '}${choice.key}. ${sanitizeForScreen(choice.label)}`,
            max,
          )}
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
    case 'web_off':
      return '웹 검색이 꺼져 있습니다(/search on)';
    case 'ask_unavailable':
      return '이 실행에서는 사용자에게 물을 수 없습니다';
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
  return shown.map((text, i) => padToWidth(` ${i === 0 ? USER_PREFIX : '  '}${text}`, columns));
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
      for (const c of m.toolCalls ?? []) out.push({ kind: 'tool', text: `${TOOL_ICON} ${c.name}` });
    }
  }
  return out;
}

const ALERT_MARK: Record<Alert['level'], string> = { info: 'ℹ', warn: '⚠', error: '✗' };

function alertTime(at: Date): string {
  const two = (n: number): string => String(n).padStart(2, '0');
  return `${two(at.getHours())}:${two(at.getMinutes())}`;
}

/** Rows of the alert list: a heading and the newest alerts. */
function alertRowCount(alerts: AlertCenter): number {
  return 1 + Math.max(1, Math.min(ALERTS_SHOWN, alerts.total));
}

function AlertsView({ alerts, columns }: { alerts: AlertCenter; columns: number }) {
  const max = Math.max(1, columns - 1);
  const list = alerts.list().slice(0, ALERTS_SHOWN);
  return (
    <Box flexDirection="column">
      <Text color="yellow" bold wrap="truncate">
        {truncateToWidth(`알림 ${alerts.total}개 (최근 ${list.length}개) · Esc 닫기`, max)}
      </Text>
      {list.length === 0 ? (
        <Text dimColor>{'  (알림 없음)'}</Text>
      ) : (
        list.map((a) => (
          <Text
            key={a.id}
            wrap="truncate"
            {...(a.level === 'error'
              ? { color: 'red' }
              : a.level === 'warn'
                ? { color: 'yellow' }
                : { dimColor: true })}
          >
            {truncateToWidth(
              `  ${alertTime(a.at)} ${ALERT_MARK[a.level]} ${a.text.replace(/\s+/g, ' ')}`,
              max,
            )}
          </Text>
        ))
      )}
    </Box>
  );
}

/**
 * Cuts a path from the left so its end (the folder name) stays visible:
 * "…\Claude\Blackbear".
 */
function truncatePathLeft(path: string, width: number): string {
  if (textWidth(path) <= width) return path;
  if (width <= 1) return '…';
  const chars = Array.from(path);
  let out = '';
  for (let i = chars.length - 1; i >= 0; i--) {
    const next = (chars[i] ?? '') + out;
    if (textWidth(next) > width - 1) break;
    out = next;
  }
  return `…${out}`;
}

/** Rows the editor occupies, matching EditorView (cursor block included). */
function editorRows(state: EditorState, columns: number): number {
  if (state.text === '') return 1;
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
  /** 0-based screen row of the status line. */
  statusRow: number;
  /** Rows of the pinned prompt at the top (0 = none), and where that prompt starts in the transcript. */
  headerRows: number;
  headerTop: number;
  /** First column of the alert indicator, or -1 when it is not shown, and its width. */
  alertsX: number;
  alertsWidth: number;
  /** Approval question: rows from its heading to the first choice, and the diff scroll range. */
  approvalChoicesTop: number;
  /** Model question: rows from its heading to the first choice. */
  questionChoicesTop: number;
  approvalPage: number;
  approvalMaxOffset: number;
  /** Conversation rows on screen: first screen row, how many, and their transcript index. */
  conversationTop: number;
  conversationRows: number;
  viewTop: number;
  /** Rows of the session list (Ctrl+R) from the top of the screen, or empty when closed. */
  browserRows: readonly BrowserRow[];
  browserHeight: number;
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
    for (const text of props.startNotes ?? []) {
      initial.push({ id: nextId.current++, kind: 'info', text });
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
  /** Highest context notice level shown so far (0, 80, 90); lowered again when usage drops. */
  const contextNoticeRef = useRef(0);
  const [frame, setFrame] = useState(0);
  // Bumped after commands that change model/mode, on scroll and on resize.
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => setRevision((r) => r + 1), []);
  const buffer = useRef('');
  const editorRef = useRef<EditorState>(EMPTY_EDITOR);
  const busyRef = useRef(false);
  const queueRef = useRef<string[]>([]);
  // Working time summed over finished turns, and the start of the running turn.
  const workDoneRef = useRef(0);
  const turnStartRef = useRef<number | null>(null);
  // When the last turn finished (shown while idle).
  const lastDoneRef = useRef<Date | null>(null);
  const alerts = useMemo(() => props.alerts ?? new AlertCenter(), [props.alerts]);
  const [alertsOpen, setAlertsOpen] = useState(false);
  const alertsOpenRef = useRef(false);
  const [markdown, setMarkdown] = useState(props.markdown ?? true);
  const markdownRef = useRef(props.markdown ?? true);
  const selectedRef = useRef(0);
  // Editor text for which the popup was dismissed with Esc.
  const dismissedRef = useRef<string | null>(null);
  const history = useRef(new InputHistory());
  const transcript = useRef(new TranscriptRows());
  // Scrolling: follow the end, or stay at an absolute top row while reading older output.
  const scrollRef = useRef({ follow: true, top: 0 });
  const screenRef = useRef<ScreenMap>({
    viewHeight: 1,
    total: 0,
    popupTop: -1,
    popup: null,
    statusRow: -1,
    headerRows: 0,
    headerTop: 0,
    alertsX: -1,
    alertsWidth: 0,
    approvalChoicesTop: 1,
    questionChoicesTop: 1,
    approvalPage: 1,
    approvalMaxOffset: 0,
    browserRows: [],
    browserHeight: 1,
    conversationTop: 0,
    conversationRows: 0,
    viewTop: 0,
  });
  // Text selected with the mouse in the conversation (copied when the button is released).
  const [selection, setSelection] = useState<Selection | null>(null);
  const selectionRef = useRef<Selection | null>(null);
  const draggingRef = useRef(false);
  // The transcript rows and lines as last drawn (to copy what was selected).
  const drawnRef = useRef<{ rows: readonly DisplayRow[]; lines: readonly Line[] }>({
    rows: [],
    lines: [],
  });
  // A short note in the guidance row (e.g. "copied"), until the next key.
  const [notice, setNotice] = useState<string | null>(null);

  /**
   * Puts text on the clipboard: the terminal escape OSC 52 (works over SSH and in
   * Windows Terminal) and the system clipboard where Blackbear can reach it.
   */
  const copyText = useCallback(
    async (text: string): Promise<boolean> => {
      if (text === '') return false;
      stdout.write(
        `${ESC_CHAR}]52;c;${Buffer.from(text, 'utf8').toString('base64')}${String.fromCharCode(7)}`,
      );
      if (!props.clipboard?.write) return true;
      try {
        await props.clipboard.write(text);
        return true;
      } catch {
        // The terminal may still have taken it through OSC 52.
        return true;
      }
    },
    [props.clipboard, stdout],
  );
  // Images pasted with Alt+V, by marker number, until the input is sent.
  const imagesRef = useRef(new Map<number, ImageAttachment>());
  const imageSeq = useRef(0);
  // Long pasted text, by marker, until the message with it is sent (queued ones too).
  const pastesRef = useRef(new Map<string, string>());
  const pasteSeq = useRef(0);
  const expandPastes = useCallback((text: string): string => {
    let out = text;
    for (const [marker, content] of pastesRef.current) {
      if (!out.includes(marker)) continue;
      out = out.split(marker).join(content);
      pastesRef.current.delete(marker);
    }
    return out;
  }, []);
  // Text files pasted with Alt+V, by path, until the input is sent.
  const filesRef = useRef(new Map<string, string>());
  // Session list opened with Ctrl+R over the whole conversation area.
  const [browser, setBrowser] = useState<SessionBrowserState | null>(null);
  const browserRef = useRef<SessionBrowserState | null>(null);
  // `/effort edit`: the checklist of levels the model in use takes.
  const [effortEdit, setEffortEdit] = useState<EffortEditorState | null>(null);
  const effortEditRef = useRef<EffortEditorState | null>(null);
  const showEffortEdit = useCallback((next: EffortEditorState | null) => {
    effortEditRef.current = next;
    setEffortEdit(next);
  }, []);
  // A dialog in the middle of the screen (`/server add`, `/config`, `/sandbox`).
  const [form, setForm] = useState<FormState | null>(null);
  const formRef = useRef<FormState | null>(null);
  const showForm = useCallback((next: FormState | null) => {
    formRef.current = next;
    setForm(next);
  }, []);
  // Approval question waiting for an answer, the highlighted choice and the diff scroll.
  const [approval, setApproval] = useState<PendingApproval | null>(null);
  const [approvalSelected, setApprovalSelected] = useState(0);
  const [approvalOffset, setApprovalOffset] = useState(0);
  const approvalOffsetRef = useRef(0);
  const approvalRef = useRef<{ pending: PendingApproval | null; selected: number }>({
    pending: null,
    selected: 0,
  });
  // Question from the model (ask_user): the highlighted choice, and whether the
  // person is typing an answer of their own in the editor instead.
  const [question, setQuestion] = useState<PendingQuestion | null>(null);
  const [questionSelected, setQuestionSelected] = useState(0);
  const [answering, setAnswering] = useState(false);
  const questionRef = useRef<{
    pending: PendingQuestion | null;
    selected: number;
    answering: boolean;
  }>({ pending: null, selected: 0, answering: false });
  // Tool details (result previews) shown under tool lines; toggled with Ctrl+O.
  const [expanded, setExpanded] = useState(false);
  // Transcript line of each running tool call, updated when its result arrives.
  const toolLines = useRef(new Map<string, { id: number; label: string }>());
  /** One line per sub-agent of a delegate_tasks call (ADR 0024), keyed "callId:index". */
  const subagentLines = useRef(new Map<string, { id: number; head: string }>());

  const push = useCallback((kind: LineKind, text: string, detail?: string) => {
    const id = nextId.current++;
    setLines((prev) => [...prev, { id, kind, text, ...(detail === undefined ? {} : { detail }) }]);
    return id;
  }, []);

  const updateLine = useCallback((id: number, text: string, detail?: string, peek?: number) => {
    setLines((prev) =>
      prev.map((l) =>
        l.id === id
          ? { ...l, text, ...(detail ? { detail } : {}), ...(detail && peek ? { peek } : {}) }
          : l,
      ),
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
      approvalOffsetRef.current = 0;
      setApproval(pending);
      setApprovalSelected(0);
      setApprovalOffset(0);
      if (pending) {
        setActivity((a) =>
          a.phase === 'idle' ? a : { phase: 'approval', verb: a.verb, tool: pending.request.tool },
        );
      } else {
        // Answered: the tool runs now (or was refused and the turn goes on).
        setActivity((a) =>
          a.phase === 'approval' ? { phase: 'tool', verb: a.verb, tool: a.tool } : a,
        );
      }
    });
  }, [props.approvals]);

  useEffect(() => {
    const port = props.questions;
    if (!port) return undefined;
    return port.subscribe((pending) => {
      questionRef.current = { pending, selected: 0, answering: false };
      setQuestion(pending);
      setQuestionSelected(0);
      setAnswering(false);
      if (pending) {
        setActivity((a) =>
          a.phase === 'idle' ? a : { phase: 'question', verb: a.verb, tool: 'ask_user' },
        );
      }
    });
  }, [props.questions]);

  // The notice above the input (a new version) may arrive after the start.
  const [inputNotice, setInputNotice] = useState<string | null>(
    () => props.notice?.current() ?? null,
  );
  useEffect(() => {
    const port = props.notice;
    if (!port) return undefined;
    setInputNotice(port.current());
    return port.subscribe(() => setInputNotice(port.current()));
  }, [props.notice]);

  // Re-render when alerts arrive (the status line shows the unread count).
  useEffect(() => alerts.subscribe(() => setRevision((r) => r + 1)), [alerts]);

  const showAlerts = useCallback(
    (open: boolean) => {
      alertsOpenRef.current = open;
      setAlertsOpen(open);
      if (open) alerts.markAllRead();
    },
    [alerts],
  );

  const showBrowser = useCallback((next: SessionBrowserState | null) => {
    browserRef.current = next;
    setBrowser(next);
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

  /** Scrolls so the transcript row `top` is the first one shown (clamped). */
  const scrollTo = useCallback(
    (top: number) => {
      const { total, viewHeight } = screenRef.current;
      const maxTop = Math.max(0, total - viewHeight);
      const next = Math.min(maxTop, Math.max(0, top));
      scrollRef.current = next >= maxTop ? { follow: true, top: 0 } : { follow: false, top: next };
      refresh();
    },
    [refresh],
  );

  // Model list for /model choices; a failure only leaves the list empty.
  // Reloaded when /server switches to another server.
  const [modelsVersion, setModelsVersion] = useState(0);
  const reloadModels = useCallback(() => setModelsVersion((v) => v + 1), []);
  useEffect(() => {
    let alive = true;
    models
      .list()
      .then((list) => {
        if (alive) setModelChoices(list);
      })
      .catch(() => {
        if (alive) setModelChoices([]);
      });
    return () => {
      alive = false;
    };
  }, [models, modelsVersion]);

  // Background tasks (ADR 0025): a line when one starts and when it ends, with an alert.
  const tasks = props.tasks ?? null;
  useEffect(() => {
    if (!tasks) return;
    return tasks.onChange((t, change) => {
      if (change === 'started') {
        push('info', `작업 #${t.id} 시작: ${sanitizeForScreen(t.title)}`);
      } else if (change === 'ended') {
        const how = taskStatusText(t.status);
        const changed = t.changes?.length ?? 0;
        const files = t.isolated
          ? changed > 0
            ? ` · 복사본 변경 ${changed}개 · 확인 /task diff ${t.id} · 합치기 /task apply ${t.id}`
            : ' · 변경 없음'
          : t.files > 0
            ? ` · 파일 ${t.files}개 변경`
            : '';
        const text = `작업 #${t.id} ${how}: ${sanitizeForScreen(t.title)} · 호출 ${t.iteration}${files} · /task show ${t.id}`;
        push(t.status === 'completed' ? 'info' : 'error', text);
        alerts.push(t.status === 'completed' ? 'info' : 'warn', text);
      }
    });
  }, [tasks, push, alerts]);

  // Model calls of the running turn against its limit ("호출 3/50").
  const [iteration, setIteration] = useState<{ n: number; max: number | null } | null>(null);

  useEffect(() => {
    const offs = [
      events.on('iteration_start', (e) => setIteration({ n: e.iteration, max: e.maxIterations })),
      // Changes asked for during the answer, now in effect (ADR 0043).
      events.on('changes_applied', (e) => {
        const parts = [
          e.model !== undefined ? `모델 ${e.model}${e.server ? ` (${e.server})` : ''}` : '',
          e.mode !== undefined ? `${MODE_LABEL[e.mode]} 모드` : '',
        ].filter((t) => t !== '');
        const text = `응답이 끝나 바꿨습니다: ${parts.join(' · ')}`;
        if (e.conversationReset) {
          setLines([
            { id: nextId.current++, kind: 'banner', text: '' },
            {
              id: nextId.current++,
              kind: 'info',
              text: `${text}\n${e.mode !== undefined && isResearch(e.mode) ? '자료 조사는' : '작업 폴더 작업은'} 새 대화로 시작합니다. 이전 대화는 /resume 으로 다시 열 수 있습니다.`,
            },
          ]);
        } else {
          push('info', text);
        }
      }),
      events.on('turn_start', () => {
        buffer.current = '';
        const verb =
          THINKING_VERBS[Math.floor(Math.random() * THINKING_VERBS.length)] ?? '생각하는 중';
        turnStartRef.current = Date.now();
        setActivity({ phase: 'thinking', verb });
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
          a.phase === 'idle' ? a : { phase: 'tool', verb: a.verb, tool: e.toolName },
        );
        const label = e.summary ? `${e.toolName} ${e.summary}` : e.toolName;
        // The activity line says whether it is waiting for approval or running.
        toolLines.current.set(e.callId, { id: push('tool', `${TOOL_ICON} ${label}`), label });
      }),
      events.on('tool_result', (e) => {
        setActivity((a) => (a.phase === 'idle' ? a : { phase: 'thinking', verb: a.verb }));
        const line = toolLines.current.get(e.callId);
        const label = line?.label ?? e.toolName;
        if (e.masked > 0) {
          alerts.push(
            'warn',
            `${e.toolName} 결과에서 비밀값처럼 보이는 값 ${e.masked}개를 가리고 보냈습니다`,
          );
        }
        if (e.summary === 'BB_POLICY_FILE_DENIED') {
          alerts.push('warn', `${label}: 민감 파일이라 읽지 않았습니다`);
        }
        const masked = e.masked > 0 ? ` · 비밀값 ${e.masked}개 가림` : '';
        const text = e.ok
          ? `✓ ${label} (${e.summary}${masked})`
          : `✗ ${label} (${e.summary}${e.detail ? `: ${e.detail}` : ''})`;
        // A command's output shows its first rows without Ctrl+O.
        const peek = e.toolName === 'run_command' ? COMMAND_PEEK_ROWS : undefined;
        if (line) updateLine(line.id, text, e.ok ? e.detail : undefined, peek);
        else push('tool', text);
        toolLines.current.delete(e.callId);
      }),
      events.on('subagent_start', (e) => {
        const head = `${e.index + 1}/${e.total} ${sanitizeForScreen(e.title)}`;
        subagentLines.current.set(`${e.callId}:${e.index}`, {
          id: push('tool', `   ◐ ${head} · 시작`),
          head,
        });
      }),
      events.on('subagent_step', (e) => {
        const line = subagentLines.current.get(`${e.callId}:${e.index}`);
        if (!line) return;
        const doing = e.toolName
          ? ` · ${e.toolName}${e.summary ? ` ${sanitizeForScreen(e.summary)}` : ''}`
          : ' · 생각 중';
        updateLine(line.id, `   ◐ ${line.head} · 호출 ${e.iteration}${doing}`);
      }),
      events.on('subagent_end', (e) => {
        const key = `${e.callId}:${e.index}`;
        const line = subagentLines.current.get(key);
        if (!line) return;
        const text =
          e.status === 'completed'
            ? `   ✓ ${line.head} · 호출 ${e.iterations}`
            : `   ✗ ${line.head} · ${SUBAGENT_STATUS_TEXT[e.status] ?? e.status} · 호출 ${e.iterations}`;
        updateLine(line.id, text);
        subagentLines.current.delete(key);
      }),
      events.on('file_changed', (e) => {
        const { preview } = e;
        const what = preview.created ? '만듦' : '수정';
        const by = e.by === 'auto' ? ' · 자동 적용' : e.by === 'session' ? ' · 세션 승인' : '';
        push(
          'diff',
          `✎ ${sanitizeForScreen(preview.path)} ${what} (+${preview.added} -${preview.removed})${by} · /undo 로 되돌리기`,
          preview.lines.join('\n'),
        );
      }),
      events.on('tool_denied', (e) => {
        setActivity((a) => (a.phase === 'idle' ? a : { phase: 'thinking', verb: a.verb }));
        const line = toolLines.current.get(e.callId);
        const text = `⛔ ${line?.label ?? e.toolName} 거부됨: ${deniedText(e.reason)}`;
        if (line) updateLine(line.id, text);
        else push('tool', text);
        toolLines.current.delete(e.callId);
      }),
      events.on('context_trimmed', (e) => {
        const text = `오래된 메시지 ${e.droppedMessages}개를 이번 요청의 컨텍스트에서 제외했습니다 (약 ${e.estimatedTokens} 토큰). /compact 로 요약해 두면 내용을 잃지 않습니다`;
        push('info', text);
        alerts.push('info', text);
      }),
      events.on('error', (e) => {
        push('error', `[${e.code}] ${e.message}`);
        // A user's own cancel is not worth an alert.
        if (e.code !== 'BB_AGENT_CANCELLED') alerts.push('error', `[${e.code}] ${e.message}`);
      }),
      events.on('turn_end', (e) => {
        if (turnStartRef.current !== null) {
          workDoneRef.current += Date.now() - turnStartRef.current;
          turnStartRef.current = null;
        }
        lastDoneRef.current = new Date();
        // A cancelled/failed stream never produced assistant_message: keep what was shown.
        if (buffer.current.trim() !== '')
          push('assistant', `${buffer.current.trimEnd()} …(중단됨)`);
        buffer.current = '';
        setStreaming('');
        setActivity({ phase: 'idle' });
        setIteration(null);
        if (e.status === 'completed' && e.usage && e.usage.completionTokens > 0) {
          push('info', `모델 호출 ${e.iterations}회 · 출력 ${e.usage.completionTokens} 토큰`);
        }
        // Say so when the context is filling up, once per level (80%, 90%).
        const usage = agent.contextUsage();
        const percent = usage.limit > 0 ? (usage.used / usage.limit) * 100 : 0;
        const level = percent >= 90 ? 90 : percent >= CONTEXT_NOTICE_PERCENT ? 80 : 0;
        if (level > contextNoticeRef.current) {
          const text = `context ${Math.round(percent)}% 사용 중입니다. /compact 로 이전 대화를 요약해 줄이세요(최근 요청 2개는 그대로). /save 로 작업 상태도 남길 수 있습니다`;
          push('info', text);
          alerts.push('info', text);
        }
        contextNoticeRef.current = level;
        // After a plan, say how to carry it out (the plan stays in the conversation).
        const next = agent.modes.filter((m) => m !== 'plan' && !isResearch(m));
        if (e.status === 'completed' && agent.mode === 'plan' && next.length > 0) {
          push(
            'info',
            `계획대로 진행하려면 Shift+Tab 또는 /mode ${next.join('·')} 로 바꾼 뒤 "진행해"라고 입력하세요`,
          );
        }
      }),
    ];
    return () => {
      for (const off of offs) off();
    };
  }, [agent, events, push, updateLine, alerts]);

  // Throttle re-renders while streaming instead of rendering every delta.
  useEffect(() => {
    if (!busy) return undefined;
    const timer = setInterval(() => setStreaming(buffer.current), flushMs);
    return () => clearInterval(timer);
  }, [busy, flushMs]);

  // The light sweeping over the activity label while working (not while waiting for approval).
  const [shimmerStep, setShimmerStep] = useState(0);
  const shimmerMs = props.shimmerFrameMs ?? 90;
  useEffect(() => {
    if (
      activity.phase === 'idle' ||
      activity.phase === 'approval' ||
      activity.phase === 'question'
    ) {
      return undefined;
    }
    const timer = setInterval(() => setShimmerStep((s) => s + 1), shimmerMs);
    return () => clearInterval(timer);
  }, [activity.phase, shimmerMs]);

  // Animate the activity indicator (and its elapsed seconds) while a turn runs.
  useEffect(() => {
    if (activity.phase === 'idle') return undefined;
    const timer = setInterval(() => setFrame((f) => f + 1), activityFrameMs);
    return () => clearInterval(timer);
  }, [activity.phase, activityFrameMs]);

  // Terminal title: still while idle, a turning spinner while working, paused for approval.
  const titlePort = props.title;
  const titleFrameMs = props.titleFrameMs ?? 100;
  useEffect(() => {
    if (!titlePort) return undefined;
    if (activity.phase === 'idle') {
      titlePort.set(`${TITLE_IDLE_MARK} ${APP_NAME}`);
      return undefined;
    }
    if (activity.phase === 'approval' || activity.phase === 'question') {
      titlePort.set(
        `${TITLE_APPROVAL_MARK} ${APP_NAME} · ${activity.phase === 'approval' ? '승인' : '답'} 대기`,
      );
      return undefined;
    }
    let i = 0;
    titlePort.set(`${TITLE_SPINNER[0]} ${APP_NAME}`);
    const timer = setInterval(() => {
      i = (i + 1) % TITLE_SPINNER.length;
      titlePort.set(`${TITLE_SPINNER[i] ?? TITLE_SPINNER[0]} ${APP_NAME}`);
    }, titleFrameMs);
    return () => clearInterval(timer);
  }, [activity.phase, titlePort, titleFrameMs]);

  /**
   * Runs one turn of the conversation, showing `shown` as the user's line.
   * Commands such as /init use it to send a prepared request.
   */
  const startTurn = useCallback(
    (text: string, shown: string, images: readonly ImageAttachment[] = []): Promise<void> => {
      push('user', shown);
      const controller = new AbortController();
      active.controller = controller;
      busyRef.current = true;
      setBusy(true);
      return agent
        .runTurn(text, controller.signal, images)
        .then(() => undefined)
        .finally(() => {
          if (active.controller === controller) active.controller = null;
          busyRef.current = false;
          setBusy(false);
          refresh();
        });
    },
    [active, agent, push, refresh],
  );

  /** Work started by a command (e.g. /compact): busy, cancellable with Esc. */
  const runTask = useCallback(
    <T,>(label: string, work: (signal: AbortSignal) => Promise<T>): Promise<T> => {
      const controller = new AbortController();
      active.controller = controller;
      busyRef.current = true;
      setBusy(true);
      setActivity({ phase: 'thinking', verb: label });
      return work(controller.signal).finally(() => {
        if (active.controller === controller) active.controller = null;
        busyRef.current = false;
        setBusy(false);
        setActivity({ phase: 'idle' });
        refresh();
      });
    },
    [active, refresh],
  );

  const commandIo: CommandIo = useMemo(
    () => ({
      print: push,
      diff: (title, lines) => {
        push('diff', title, lines.join('\n'));
      },
      exit,
      task: runTask,
      table: (title, rows) => {
        const id = nextId.current++;
        setLines((prev) => [...prev, { id, kind: 'table', text: title, rows }]);
      },
      ask: startTurn,
    }),
    [push, exit, runTask, startTurn],
  );
  const context: AppContext = useMemo(
    () => ({
      agent,
      sessions,
      models,
      servers: props.servers ?? null,
      efforts: props.efforts ?? null,
      copy: copyText,
      diagram: props.diagram ?? null,
      openEffortEditor: () => {
        const view = props.efforts?.current();
        if (!view) {
          push('info', '이 실행에서는 추론 수준 목록을 저장할 수 없습니다.');
          return;
        }
        showEffortEdit(openEffortEditor(view));
      },
      sandbox: props.sandbox ?? null,
      terminalSetup: props.terminalSetup ?? null,
      maintenance: props.maintenance ?? null,
      mcp: props.mcp ?? null,
      skillSources: props.skillSources ?? null,
      tasks: props.tasks ?? null,
      config: props.config ?? null,
      saveMode: props.saveMode ?? null,
      modelChoices,
      reloadModels,
      statusRows: props.statusRows,
      resetScreen: (messages, note) => {
        const next: Line[] = [{ id: nextId.current++, kind: 'banner', text: '' }];
        for (const l of transcriptLines(messages)) next.push({ id: nextId.current++, ...l });
        if (note) next.push({ id: nextId.current++, kind: 'info', text: note });
        setLines(next);
        scrollToEnd();
      },
      markdownOn: () => markdownRef.current,
      toggleMarkdown: () => {
        markdownRef.current = !markdownRef.current;
        setMarkdown(markdownRef.current);
        return markdownRef.current;
      },
      openAlerts: () => showAlerts(true),
      openForm: (spec) => showForm(openForm(spec)),
    }),
    [
      agent,
      sessions,
      models,
      props.servers,
      props.efforts,
      props.diagram,
      copyText,
      push,
      showEffortEdit,
      props.sandbox,
      props.terminalSetup,
      props.maintenance,
      props.mcp,
      props.skillSources,
      props.tasks,
      props.saveMode,
      modelChoices,
      reloadModels,
      props.statusRows,
      scrollToEnd,
      showAlerts,
      showForm,
    ],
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
      scrollToEnd();
      // The screen keeps the short markers; the model gets the pasted text.
      const full = expandPastes(text);
      const parsed = parseSlash(full);
      if (parsed) {
        void commands.dispatch(parsed, context, commandIo).finally(() => {
          refresh();
          next();
        });
        return;
      }
      // Images whose marker is still in the text go with it; the rest are dropped.
      const images: ImageAttachment[] = [];
      for (const [n, image] of imagesRef.current) {
        if (text.includes(imageMarker(n))) images.push(image);
      }
      imagesRef.current.clear();
      // Pasted text files whose marker is still there go after the text.
      const blocks: string[] = [];
      for (const [path, content] of filesRef.current) {
        if (text.includes(fileMarker(path))) blocks.push(attachmentBlock(path, content));
      }
      filesRef.current.clear();
      const sent = blocks.length > 0 ? `${full}\n\n${blocks.join('\n\n')}` : full;
      void startTurn(sent, text, images).finally(next);
    },
    [commandIo, commands, context, expandPastes, refresh, scrollToEnd, setQueued, startTurn],
  );

  const submit = useCallback(() => {
    const text = editorRef.current.text;
    if (text.trim() === '') return;
    // An answer of the person's own to the model's question, not a new message.
    const asked = questionRef.current;
    if (asked.pending && asked.answering) {
      edit(EMPTY_EDITOR);
      asked.pending.reply({ kind: 'text', text: expandPastes(text).trim() });
      return;
    }
    const parsed = parseSlash(text);
    // A command with choices and no argument opens its selectable list instead of printing one.
    const found = parsed ? commands.find(parsed.name) : undefined;
    if (parsed && parsed.args === '' && found?.complete && !found.runsBare) {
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
      // Views and settings answer at once; model, mode and server changes are
      // held by the agent until the answer ends (ADR 0043). The rest waits.
      const now = parseSlash(expandPastes(text));
      if (now && found && runsWhileBusy(found, now.args)) {
        scrollToEnd();
        void commands.dispatch(now, context, commandIo).finally(refresh);
        return;
      }
      setQueued([...queueRef.current, text]);
      return;
    }
    run(text);
  }, [
    active,
    commandIo,
    commands,
    context,
    edit,
    exit,
    expandPastes,
    refresh,
    run,
    scrollToEnd,
    setQueued,
  ]);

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

  /**
   * Shift+Tab: the next mode the policy allows. Research mode is left out:
   * entering or leaving it starts a new conversation, so it takes /mode.
   */
  const cycleMode = useCallback(() => {
    if (isResearch(agent.mode)) {
      push(
        'info',
        '자료 조사 모드에서는 Shift+Tab을 쓰지 않습니다. 다른 모드로 바꾸려면 /mode 를 쓰세요(새 대화로 시작).',
      );
      return;
    }
    const modes = agent.modes.filter((m) => !isResearch(m));
    if (modes.length <= 1) {
      push('info', `모드: ${MODE_LABEL[agent.mode]} (관리자 정책이 다른 모드를 허용하지 않습니다)`);
      return;
    }
    // During an answer the change is held (ADR 0043): cycle from the held mode.
    const from = agent.pendingChanges.mode ?? agent.mode;
    const next = modes[(modes.indexOf(from) + 1) % modes.length] ?? 'plan';
    const now = agent.setMode(next);
    push(
      'info',
      agent.busy
        ? `지금 응답이 끝나면 ${MODE_LABEL[now]} 모드로 바뀝니다.`
        : `모드: ${MODE_LABEL[now]} - ${agent.describeMode(now)}`,
    );
    refresh();
  }, [agent, push, refresh]);

  /**
   * Alt+V: puts markers for clipboard images ([이미지 N], sent with the message)
   * and copied files ([파일: path], read by the model with read_file) into the input.
   */
  const pasteImage = useCallback(() => {
    const clipboard = props.clipboard;
    if (!clipboard) {
      push(
        'info',
        '이 환경에서는 Alt+V 붙여넣기를 지원하지 않습니다(Windows, WSL, Linux(wl-paste·xclip)).',
      );
      return;
    }
    void clipboard.read().then(
      (content) => {
        if (content === null) {
          push(
            'info',
            '클립보드에 이미지나 파일이 없습니다. 캡처(Win+Shift+S)하거나 탐색기에서 파일을 복사한 뒤 Alt+V를 누르세요.',
          );
          return;
        }
        const markers: string[] = [];
        for (const image of content.images) {
          if (image.data.length > MAX_IMAGE_BASE64) {
            push('error', '이미지가 너무 커서 뺐습니다(약 7MB까지).');
            continue;
          }
          const n = ++imageSeq.current;
          imagesRef.current.set(n, image);
          markers.push(imageMarker(n));
        }
        // Each text file is checked against the context room left before it is added.
        const usage = agent.contextUsage();
        let room = Math.max(0, usage.limit - usage.used);
        for (const file of content.files) {
          const cost = usage.unit === 'tokens' ? estimateTextTokens(file.text) : file.text.length;
          const unit = usage.unit === 'tokens' ? '토큰' : '자';
          if (cost > room) {
            push(
              'error',
              `${file.path}: 약 ${cost.toLocaleString()}${unit}라 남은 context(${room.toLocaleString()}${unit})보다 큽니다. 작업 폴더에 두고 모델이 search_text·read_file로 필요한 부분만 읽게 하세요.`,
            );
            continue;
          }
          room -= cost;
          filesRef.current.set(file.path, file.text);
          markers.push(fileMarker(file.path));
          const percent = usage.limit > 0 ? Math.round((cost / usage.limit) * 100) : 0;
          push(
            'info',
            `${fileMarker(file.path)} 약 ${cost.toLocaleString()}${unit} (context의 ${percent}%)`,
          );
        }
        for (const note of content.notes) push('info', note);
        if (markers.length === 0) return;
        const state = editorRef.current;
        const before = state.text === '' || state.text.endsWith(' ') ? '' : ' ';
        edit(insert(state, `${before}${markers.join(' ')} `));
      },
      (err: unknown) =>
        push(
          'error',
          `클립보드를 읽지 못했습니다${err instanceof Error ? `: ${err.message}` : '.'}`,
        ),
    );
  }, [agent, edit, props.clipboard, push]);

  /**
   * Keys while a dialog is open. Submitting keeps it open (busy) until the
   * command answers: errors show inside it, results go to the conversation.
   * Closed while busy, the result still arrives in the conversation.
   */
  const handleFormKey = useCallback(
    (key: Key, state: FormState) => {
      const action = formKey(state, key);
      if (action.type === 'none') return;
      if (action.type === 'cancel') {
        showForm(null);
        return;
      }
      showForm(action.state);
      if (action.type !== 'submit') return;
      const submitted = action.state;
      const stillOpen = (): boolean => formRef.current?.spec === submitted.spec;
      submitted.spec.submit(formValues(submitted), changedKeys(submitted)).then(
        (out) => {
          if (stillOpen()) showForm(null);
          if (out.length > 0) push('info', out.join('\n'));
          refresh();
        },
        (err: unknown) => {
          const message = err instanceof Error ? err.message : String(err);
          if (stillOpen()) showForm({ ...submitted, busy: false, error: message });
          else push('error', message);
        },
      );
    },
    [push, refresh, showForm],
  );

  /** Keys while `/effort edit` is open: move, toggle, save, back to the preset, close. */
  const handleEffortKey = useCallback(
    (key: Key, state: EffortEditorState) => {
      const save = (spec: Parameters<EffortPort['save']>[0]): void => {
        try {
          const view = props.efforts?.save(spec);
          showEffortEdit(null);
          if (!view) return;
          push(
            'info',
            `${view.model} 추론 수준 목록: ${effortSummary(view.spec)} (${spec ? '연결 설정에 저장' : '기본값으로 돌림'})`,
          );
          // An effort the model no longer takes goes back to the server default.
          const now = agent.reasoningEffort;
          if (
            now !== undefined &&
            !(typeof now === 'number' ? view.spec.numbers : view.spec.levels.includes(now))
          ) {
            agent.setReasoningEffort(undefined);
            push('info', `추론 수준 ${now}은(는) 목록에 없어 서버 기본값으로 돌렸습니다.`);
          }
          refresh();
        } catch (err) {
          push('error', err instanceof Error ? err.message : String(err));
        }
      };
      switch (key.type) {
        case 'move':
          if (key.to === 'up' || key.to === 'down')
            showEffortEdit(moveEffortEditor(state, key.to === 'up' ? -1 : 1));
          return;
        case 'text':
          if (key.text === ' ') showEffortEdit(toggleEffortEditor(state));
          return;
        case 'enter':
          if (state.view.connection === null) {
            push(
              'error',
              '저장된 연결이 아니라 저장할 수 없습니다. /server add 로 연결을 저장하세요.',
            );
            return;
          }
          save({ levels: editedLevels(state), numbers: state.numbers });
          return;
        case 'delete':
          if (state.view.connection !== null) save(null);
          return;
        case 'escape':
          showEffortEdit(null);
          return;
        case 'ctrl':
          if (key.key === 'c') showEffortEdit(null);
          return;
        default:
          return;
      }
    },
    [agent, props.efforts, push, refresh, showEffortEdit],
  );

  /** Ctrl+R: every saved session, this workspace and others, in the conversation area. */
  const openBrowser = useCallback(() => {
    if (!sessions) {
      push('info', '세션 저장이 꺼져 있습니다(정책·설정 또는 --ephemeral).');
      return;
    }
    // Opened from the small `/resume ` list: that list is replaced, not reopened on close.
    if (editorRef.current.text.startsWith('/resume')) edit(EMPTY_EDITOR);
    showBrowser({ sessions: sessions.list(true, SESSION_BROWSER_LIMIT), filter: '', selected: 0 });
  }, [edit, push, sessions, showBrowser]);

  /** Resumes the session at `index` of the filtered list through /resume. */
  const resumeFromBrowser = useCallback(
    (state: SessionBrowserState, index: number) => {
      const chosen = filteredSessions(state)[index];
      if (!chosen) return;
      showBrowser(null);
      edit(setText(`/resume ${chosen.id}`));
      submit();
    },
    [edit, showBrowser, submit],
  );

  /** Keys while the session list is open: they move, filter, open or close it. */
  const handleBrowserKey = useCallback(
    (key: Key, state: SessionBrowserState) => {
      const page = browserPage(screenRef.current.browserHeight);
      switch (key.type) {
        case 'move':
          if (key.to === 'up' || key.to === 'down') {
            showBrowser(moveBrowser(state, key.to === 'up' ? -1 : 1));
          } else if (key.to === 'home' || key.to === 'end') {
            showBrowser(moveBrowser(state, key.to === 'home' ? -Infinity : Infinity));
          }
          return;
        case 'page':
          showBrowser(moveBrowser(state, key.direction === 'up' ? -page : page));
          return;
        case 'enter':
          resumeFromBrowser(state, state.selected);
          return;
        case 'text':
        case 'paste': {
          // One line of search text; control characters and line breaks are dropped.
          const typed = Array.from(key.text)
            .filter((c) => (c.codePointAt(0) ?? 0) >= 0x20)
            .join('');
          if (typed !== '') showBrowser({ ...state, filter: state.filter + typed, selected: 0 });
          return;
        }
        case 'backspace':
          showBrowser({
            ...state,
            filter: Array.from(state.filter).slice(0, -1).join(''),
            selected: 0,
          });
          return;
        case 'escape':
          if (state.filter !== '') showBrowser({ ...state, filter: '', selected: 0 });
          else showBrowser(null);
          return;
        case 'ctrl':
          if (key.key === 'r' || key.key === 'c') showBrowser(null);
          else if (key.key === 'u') showBrowser({ ...state, filter: '', selected: 0 });
          return;
        default:
          return;
      }
    },
    [resumeFromBrowser, showBrowser],
  );

  /** Scrolls the diff of the open approval question. */
  const scrollApproval = useCallback((delta: number) => {
    const max = screenRef.current.approvalMaxOffset;
    const next = Math.min(max, Math.max(0, approvalOffsetRef.current + delta));
    approvalOffsetRef.current = next;
    setApprovalOffset(next);
  }, []);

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

  /** Highlights a choice of the model's question. */
  const selectQuestion = useCallback((index: number) => {
    questionRef.current.selected = index;
    setQuestionSelected(index);
  }, []);

  /** Switches between the choice list and typing an answer in the editor. */
  const setAnsweringMode = useCallback((on: boolean) => {
    questionRef.current.answering = on;
    setAnswering(on);
  }, []);

  const chooseQuestion = useCallback(
    (pending: PendingQuestion, choice: QuestionChoice | undefined) => {
      if (!choice) return;
      if (choice.answer) pending.reply(choice.answer);
      else setAnsweringMode(true);
    },
    [setAnsweringMode],
  );

  /** Keys while the model's question is open: they answer it, nothing else. */
  const handleQuestionKey = useCallback(
    (key: Key, pending: PendingQuestion) => {
      const choices = questionChoices(pending.question);
      const selected = questionRef.current.selected;
      switch (key.type) {
        case 'move':
          if (key.to === 'up' || key.to === 'down') {
            const delta = key.to === 'up' ? -1 : 1;
            selectQuestion((selected + delta + choices.length) % choices.length);
          }
          return;
        case 'enter':
          chooseQuestion(pending, choices[selected]);
          return;
        case 'escape':
          pending.reply({ kind: 'dismissed' });
          return;
        case 'text':
          chooseQuestion(
            pending,
            choices.find((c) => c.key === key.text),
          );
          return;
        case 'ctrl':
          // Ctrl+C copies elsewhere; here it only says how to answer (Esc refuses).
          if (key.key === 'c') setNotice('응답 멈추기·거부는 Esc · Ctrl+C는 복사입니다');
          return;
        default:
          return;
      }
    },
    [cancel, chooseQuestion, selectQuestion],
  );

  /**
   * Keys while an approval question is open: they answer it, nothing else.
   * Esc refuses; Ctrl+C is copy and only says so here.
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
          // Ctrl+C copies elsewhere; here it only says how to answer (Esc refuses).
          if (key.key === 'c') setNotice('응답 멈추기·거부는 Esc · Ctrl+C는 복사입니다');
          return;
        default:
          return;
      }
    },
    [cancel, selectApproval],
  );

  /** Mouse: wheel scrolls the conversation, a click on a popup item runs it. */
  const showSelection = useCallback((next: Selection | null) => {
    selectionRef.current = next;
    setSelection(next);
  }, []);

  /** Copies the mouse selection; says how much in the guidance row. */
  const copySelection = useCallback(() => {
    const sel = selectionRef.current;
    if (!sel || isEmptySelection(sel)) return;
    const { rows, lines } = drawnRef.current;
    const text = selectionText(sel, rows, lines, GUTTER);
    void copyText(text).then((ok) =>
      setNotice(
        ok
          ? `복사했습니다 (${Array.from(text).length}자) · Ctrl+C로 다시 복사 · Esc 선택 해제`
          : '복사하지 못했습니다',
      ),
    );
  }, [copyText]);

  const handleMouse = useCallback(
    (key: Extract<Key, { type: 'mouse' }>) => {
      // While a change waits for approval, the wheel scrolls its diff.
      const pendingRequest = approvalRef.current.pending?.request;
      const withDiff = pendingRequest !== undefined && approvalBody(pendingRequest).length > 0;
      if (withDiff && (key.action === 'wheel-up' || key.action === 'wheel-down')) {
        scrollApproval(key.action === 'wheel-up' ? -WHEEL_ROWS : WHEEL_ROWS);
        return;
      }
      // The session list: the wheel moves the selection, a click opens a session.
      const openList = browserRef.current;
      if (openList && !approvalRef.current.pending) {
        if (key.action === 'wheel-up' || key.action === 'wheel-down') {
          showBrowser(moveBrowser(openList, key.action === 'wheel-up' ? -1 : 1));
        } else if (key.action === 'press') {
          const index = screenRef.current.browserRows[key.y - 1]?.index;
          if (index !== undefined) resumeFromBrowser(openList, index);
        }
        return;
      }
      if (key.action === 'wheel-up') {
        scrollBy(-WHEEL_ROWS);
        return;
      }
      if (key.action === 'wheel-down') {
        scrollBy(WHEEL_ROWS);
        return;
      }
      // Selecting conversation text: press, drag, release copies.
      const { conversationTop, conversationRows, viewTop } = screenRef.current;
      const screenRow = key.y - 1;
      const inConversation =
        screenRow >= conversationTop && screenRow < conversationTop + conversationRows;
      const point = {
        row:
          viewTop +
          Math.min(Math.max(screenRow - conversationTop, 0), Math.max(0, conversationRows - 1)),
        col: Math.max(0, key.x - 1),
      };
      if (key.action === 'drag') {
        const sel = selectionRef.current;
        if (draggingRef.current && sel) showSelection({ anchor: sel.anchor, focus: point });
        return;
      }
      if (key.action === 'release') {
        if (!draggingRef.current) return;
        draggingRef.current = false;
        const sel = selectionRef.current;
        if (!sel || isEmptySelection(sel)) showSelection(null);
        else copySelection();
        return;
      }
      if (key.action === 'press' && inConversation && !approvalRef.current.pending) {
        draggingRef.current = true;
        setNotice(null);
        showSelection({ anchor: point, focus: point });
        return;
      }
      if (key.action === 'press' && selectionRef.current) showSelection(null);
      if (key.action !== 'press') return;
      // A click on the pinned prompt at the top scrolls back to where it was asked.
      const { headerRows, headerTop } = screenRef.current;
      if (headerRows > 0 && key.y - 1 < headerRows) {
        scrollTo(headerTop);
        return;
      }
      // The alert indicator at the right end of the status line opens or closes the list.
      const { statusRow, alertsX } = screenRef.current;
      const { alertsWidth } = screenRef.current;
      const column = key.x - 1;
      if (
        alertsX >= 0 &&
        key.y - 1 === statusRow &&
        column >= alertsX &&
        column < alertsX + alertsWidth
      ) {
        showAlerts(!alertsOpenRef.current);
        return;
      }
      const asked = questionRef.current;
      if (asked.pending && !asked.answering) {
        const index = key.y - 1 - screenRef.current.popupTop - screenRef.current.questionChoicesTop;
        chooseQuestion(asked.pending, questionChoices(asked.pending.question)[index]);
        return;
      }
      const pending = approvalRef.current.pending;
      if (pending) {
        // The heading (and the diff) come first; the choices follow.
        const index = key.y - 1 - screenRef.current.popupTop - screenRef.current.approvalChoicesTop;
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
    [
      activate,
      chooseQuestion,
      copySelection,
      showSelection,
      resumeFromBrowser,
      scrollApproval,
      scrollBy,
      scrollTo,
      select,
      showAlerts,
      showBrowser,
    ],
  );

  const handleKey = useCallback(
    (key: Key) => {
      if (key.type === 'mouse') {
        // A dialog covers the conversation: nothing behind it is selected or clicked.
        if (formRef.current && !approvalRef.current.pending) return;
        handleMouse(key);
        return;
      }
      setNotice(null);
      if (selectionRef.current) {
        if (key.type === 'ctrl' && key.key === 'c') {
          copySelection();
          return;
        }
        if (key.type === 'escape') {
          showSelection(null);
          return;
        }
      }
      const asked = questionRef.current;
      if (asked.pending && !asked.answering) {
        handleQuestionKey(key, asked.pending);
        return;
      }
      // Typing an answer: Esc goes back to the choices.
      if (asked.pending && asked.answering && key.type === 'escape') {
        setAnsweringMode(false);
        return;
      }
      if (browserRef.current && !approvalRef.current.pending) {
        handleBrowserKey(key, browserRef.current);
        return;
      }
      if (formRef.current && !approvalRef.current.pending) {
        handleFormKey(key, formRef.current);
        return;
      }
      if (effortEditRef.current && !approvalRef.current.pending) {
        handleEffortKey(key, effortEditRef.current);
        return;
      }
      const pendingBody = approvalRef.current.pending
        ? approvalBody(approvalRef.current.pending.request)
        : [];
      if (key.type === 'page' && pendingBody.length > 0) {
        const page = Math.max(1, screenRef.current.approvalPage - 1);
        scrollApproval(key.direction === 'up' ? -page : page);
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
      if (key.type === 'ctrl' && key.key === 'r') {
        openBrowser();
        return;
      }
      if (key.type === 'function' && key.n === 2) {
        showAlerts(!alertsOpenRef.current);
        return;
      }
      if (key.type === 'ctrl' && key.key === 'o') {
        setExpanded((e) => !e);
        return;
      }
      if (alertsOpenRef.current && (key.type === 'escape' || key.type === 'enter')) {
        showAlerts(false);
        return;
      }
      const popup = currentPopup();
      if (popup && handlePopupKey(key, popup)) return;
      const state = editorRef.current;
      // "?" on an empty input shows the shortcuts instead of typing a question mark.
      if (key.type === 'text' && key.text === '?' && state.text === '') {
        void commands.dispatch({ name: 'help', args: '' }, context, commandIo);
        return;
      }
      switch (key.type) {
        case 'text':
          edit(insert(state, key.text));
          return;
        case 'paste': {
          // A long paste folds into "[n줄 입력 #k]"; it goes out in full with the message.
          const count = key.text.replace(/\n+$/, '').split('\n').length;
          if (count < PASTE_FOLD_LINES) {
            edit(insert(state, key.text));
            return;
          }
          const marker = pasteMarker(++pasteSeq.current, count);
          pastesRef.current.set(marker, key.text.replace(/\n+$/, ''));
          edit(insert(state, marker));
          return;
        }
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
        case 'paste-image':
          pasteImage();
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
              // Ctrl+C copies, as in other programs: a selection (handled above),
              // else the input. Esc stops an answer; Ctrl+D or /exit ends.
              if (state.text !== '') {
                const text = state.text;
                void copyText(text).then((ok) =>
                  setNotice(
                    ok
                      ? `입력을 복사했습니다 (${Array.from(text).length}자)`
                      : '복사하지 못했습니다',
                  ),
                );
              } else {
                setNotice(
                  '복사할 글자가 없습니다 · 마우스로 끌어 선택하면 복사 · 응답 멈추기 Esc · 끝내기 Ctrl+D 또는 /exit',
                );
              }
              return;
            case 'v':
              // Where the terminal does not paste Ctrl+V itself: images and files, like Alt+V.
              pasteImage();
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
      handleBrowserKey,
      handleMouse,
      handlePopupKey,
      scrollApproval,
      scrollBy,
      submit,
      showAlerts,
      commands,
      context,
      commandIo,
      openBrowser,
      handleEffortKey,
      handleFormKey,
      copySelection,
      showSelection,
      pasteImage,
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

  // Context fill level; recomputed when the conversation, model or mode changes.
  const contextUsage = useMemo(() => agent.contextUsage(), [agent, lines, revision]);

  // ---- Layout: the whole screen, top to bottom ----
  const columns = stdout.columns > 0 ? stdout.columns : 80;
  const rows = stdout.rows > 0 ? stdout.rows : 24;
  // Ink redraws the whole screen on every update once its output reaches the
  // terminal height, so the app uses one row less than the screen.
  const height = Math.max(6, rows - 1);
  const banner = bannerRows(props.banner, columns);

  const built = transcript.current.build(lines, columns, banner, { expanded, markdown });
  // A running tool's gear turns into a spinner (not while it waits for an answer).
  const spinning =
    activity.phase !== 'idle' && activity.phase !== 'approval' && activity.phase !== 'question'
      ? new Set([...toolLines.current.values()].map((l) => `${l.id}:0`))
      : null;
  const all =
    spinning && spinning.size > 0
      ? built.map((r) =>
          spinning.has(r.key) && r.text.startsWith(TOOL_ICON)
            ? { ...r, pulse: frame % 2 === 0 ? ('bright' as const) : ('dim' as const) }
            : r,
        )
      : built;
  const streamingNow = busy ? streaming : '';
  if (streamingNow !== '') {
    all.push(
      ...lineRows(
        { id: STREAM_LINE_ID, kind: 'assistant', text: streamingNow },
        lines.length,
        columns,
        banner,
        { markdown },
      ),
    );
  }

  // Only one list opens above the input: an approval question, the alerts, or the command list.
  // The session list (Ctrl+R) takes the whole conversation area; an approval question still wins.
  const browserOpen = browser !== null && !approval;
  // A dialog takes the whole conversation area; an approval question still wins.
  const formOpen = form !== null && !approval && !browserOpen;
  const effortOpen = effortEdit !== null && !approval && !browserOpen && !formOpen;
  const effortRows = effortOpen && effortEdit ? effortEditorRows(effortEdit, columns) : [];
  const popup =
    approval ||
    alertsOpen ||
    browserOpen ||
    formOpen ||
    effortOpen ||
    dismissedRef.current === editor.text
      ? null
      : slashPopup(commands, editor.text, selected, context);
  const queued = queueRows(queue, columns);
  const now = Date.now();
  const workMs =
    workDoneRef.current + (turnStartRef.current === null ? 0 : now - turnStartRef.current);
  const activityBase = activityText(activity, workMs, lastDoneRef.current);
  // How many model calls of the limit the turn has used, while it works.
  const activityParts =
    iteration && activity.phase !== 'idle'
      ? {
          ...activityBase,
          label: `${activityBase.label} [호출 ${iteration.n}${iteration.max === null ? '' : `/${iteration.max}`}]`,
        }
      : activityBase;
  // Cut to the screen width; the label keeps its shimmer only while it is whole.
  const activityRoom = Math.max(1, columns - 3);
  const activityFull = truncateToWidth(activityParts.label + activityParts.detail, activityRoom);
  const labelFits = activityFull.startsWith(activityParts.label);
  const activityLabel = labelFits ? activityParts.label : activityFull;
  const activityDetail = labelFits ? activityFull.slice(activityParts.label.length) : '';
  const shimmering = activity.phase !== 'idle' && activity.phase !== 'approval' && labelFits;
  const inputRows = editorRows(editor, columns);
  // Fixed rows below the conversation: queue, activity line, separator, input, status
  // line and the guidance row (unless it goes to the footer in the screen's last row).
  // The popup is not counted: it covers the bottom of the conversation instead of
  // scrolling it, so opening a list does not move the text.
  const hintRows = props.footer ? 0 : 1;
  // A blank row and the activity line sit between the conversation and the input;
  // the command list takes their place while it is open.
  const listOpen = popup !== null || browserOpen || formOpen || effortOpen;
  const activityRows = listOpen ? 0 : ACTIVITY_BLOCK_ROWS;
  const bottomRows = queued.length + ACTIVITY_BLOCK_ROWS + 1 + inputRows + 1 + 1 + hintRows;
  let viewHeight = Math.max(1, height - bottomRows);
  const scroll = scrollRef.current;
  let view = viewport(all, viewHeight, scroll.follow, scroll.top);
  // Pin the prompt the visible answer belongs to when it has scrolled off the top.
  let header: string[] = [];
  let headerTop = 0;
  const sticky = browserOpen || formOpen ? null : stickyPrompt(all, lines, view.top);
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
      // The blank row above the prompt, so the question shows with its spacing.
      const index = lines.indexOf(sticky);
      const start = all.findIndex((r) => r.userStart && r.line === index);
      headerTop = Math.max(0, start - 1);
      viewHeight = Math.max(1, viewHeight - header.length);
      view = shorter;
    }
  }
  const approvalShape = approval ? approvalLayout(approval, viewHeight) : null;
  const shownQuestion = question && !answering ? question : null;
  const questionShape = shownQuestion ? questionLayout(shownQuestion.question, columns) : null;
  const popupRows = approvalShape
    ? approvalShape.total
    : questionShape
      ? questionShape.total
      : browserOpen || formOpen
        ? viewHeight + ACTIVITY_BLOCK_ROWS
        : effortOpen
          ? effortRows.length
          : alertsOpen
            ? alertRowCount(alerts)
            : popupRowCount(popup);
  const sessionRows =
    browserOpen && browser ? browserRows(browser, popupRows, columns, sessions?.currentId) : [];
  const dialog = formOpen && form ? formLayout(form, columns, popupRows) : null;
  const approvalMaxOffset = approvalShape
    ? Math.max(0, approvalShape.diffTotal - approvalShape.diffShown)
    : 0;
  const shownApprovalOffset = Math.min(approvalOffset, approvalMaxOffset);
  const shownHeight = Math.max(0, viewHeight + ACTIVITY_BLOCK_ROWS - activityRows - popupRows);
  // A question or approval pushes the conversation up instead of covering its end.
  const pushUp = (approvalShape !== null || questionShape !== null) && scroll.follow;
  const shownStart = pushUp ? Math.max(0, view.rows.length - shownHeight) : 0;
  const shownRows = view.rows.slice(shownStart, shownStart + shownHeight);
  const shownTop = view.top + shownStart;
  const blankRows = Math.max(0, shownHeight - shownRows.length);
  const popupTop = header.length + shownHeight;
  // Rows: list, queue, blank row and activity line (not while the command list is open), separator, input, status line.
  const inputTop = popupTop + popupRows + queued.length + activityRows + 1;
  const statusRow = inputTop + inputRows + 1; // below the input and its lower separator

  // ---- Status line: mode · model level · folder · title, alerts and context right ----
  // Held changes (ADR 0043) show as "지금 → 다음" until the answer ends.
  const pendingChange = agent.pendingChanges;
  const mode = agent.mode;
  const modeShown = `${MODE_LABEL[mode]}${pendingChange.mode && pendingChange.mode !== mode ? ` → ${MODE_LABEL[pendingChange.mode]}` : ''}`;
  const modelText = truncateToWidth(
    `${agent.model}${pendingChange.model && pendingChange.model !== agent.model ? ` → ${pendingChange.model}` : ''}`,
    Math.max(8, Math.floor(columns / 3)),
  );
  const levelText = agent.reasoningEffort ?? '기본';
  const contextShown = contextStatus(contextUsage);
  const firstQuestion = agent.conversation.messages.find((m) => m.role === 'user')?.content ?? '';
  const title = firstQuestion.split('\n')[0]?.trim() || '새 대화';
  const alertText =
    alerts.unread > 0
      ? `⚠ 새 알림 ${alerts.unread}`
      : alerts.total > 0
        ? `알림 ${alerts.total}`
        : '';
  const sep = ' · ';
  // Commands run without isolation: say so next to the mode, always.
  const unisolated = agent.exec?.level === 'L0' ? '격리 없음' : '';
  // The person's own policy, not a company's (ADR 0033): always in sight.
  const personalMark = props.personal === true ? '개인 모드' : '';
  // Web search on for this session (ADR 0009): the model may search and open pages.
  const webOn = agent.webSearch === 'on' ? WEB_MARK : '';
  const leftFixed = textWidth(
    `${modeShown}${webOn ? ` ${webOn}` : ''}${unisolated ? `${sep}${unisolated}` : ''}${personalMark ? `${sep}${personalMark}` : ''}${sep}${modelText} ${levelText}`,
  );
  // Right end: alerts (when any), then the context fill level at the very end.
  const alertGap = '  ';
  const rightWidth =
    textWidth(contextShown.text) + (alertText === '' ? 0 : textWidth(alertText) + alertGap.length);
  let room = columns - 1 - leftFixed - rightWidth - 1;
  let cwdText = '';
  let titleText = '';
  const workspace = props.workspace ?? '';
  if (workspace !== '' && room >= sep.length + 6) {
    room -= sep.length;
    // The folder keeps its end visible; the title gets what is left (at least a few characters).
    const titleMin = Math.min(textWidth(title), 12);
    const cwdRoom = Math.max(6, room - sep.length - titleMin);
    cwdText = truncatePathLeft(workspace, Math.min(textWidth(workspace), cwdRoom));
    room -= textWidth(cwdText);
  }
  if (room >= sep.length + 4) titleText = truncateToWidth(title, room - sep.length);
  const leftWidth =
    leftFixed +
    (cwdText ? sep.length + textWidth(cwdText) : 0) +
    (titleText ? sep.length + textWidth(titleText) : 0);
  const alertsX = alertText === '' ? -1 : columns - 1 - rightWidth;
  const gap = Math.max(1, columns - 1 - leftWidth - rightWidth);

  screenRef.current = {
    viewHeight,
    total: all.length,
    popupTop: popup || approval || shownQuestion || alertsOpen ? popupTop : -1,
    popup,
    statusRow,
    headerRows: header.length,
    headerTop,
    alertsX,
    alertsWidth: textWidth(alertText),
    approvalChoicesTop: approvalShape?.choicesTop ?? 1,
    questionChoicesTop: questionShape?.choicesTop ?? 1,
    approvalPage: approvalShape?.diffShown ?? 1,
    approvalMaxOffset,
    browserRows: sessionRows,
    browserHeight: popupRows,
    conversationTop: header.length,
    conversationRows: shownRows.length,
    viewTop: shownTop,
  };
  drawnRef.current = { rows: all, lines };

  // Put the real terminal cursor where the editor cursor is, so the IME
  // composition window and text appear in place.
  // With a dialog open the cursor sits in its focused text field (IME composition shows
  // there); on a choice or a switch it is hidden rather than left on the input line.
  const inputCursor = formOpen
    ? dialog?.cursor
      ? { x: dialog.cursor.column, y: popupTop + dialog.cursor.row }
      : undefined
    : editorCursorPosition(editor, columns, inputTop);
  setCursorPosition(inputCursor);
  // The frame starts at the top-left corner, so this is also the absolute position (footer.ts).
  props.footer?.setCursor(inputCursor ?? null);

  // ---- Guidance row under the status line ----
  let hint = KEY_HINTS;
  let hintTone: 'dim' | 'scroll' = 'dim';
  if (shownQuestion) {
    hint = '↑↓ 선택 · Enter 확인 · 숫자 키 · 클릭 · Esc 답하지 않기';
  } else if (question && answering) {
    hint = '질문에 대한 답을 입력하고 Enter · Esc 선택지로 돌아가기';
  } else if (approval) {
    hint =
      approvalBody(approval.request).length > 0
        ? '↑↓ 선택 · Enter 확인 · 1/2/3 · 휠·PgUp/PgDn 내용 스크롤 · Esc 거부'
        : '↑↓ 선택 · Enter 확인 · 1/2/3 · 클릭 · Esc 거부';
  } else if (browserOpen) {
    hint =
      '↑↓·휠 선택 · PgUp/PgDn 쪽 · 입력해서 찾기 · Enter·클릭 열기 · Esc 찾기 지움/닫기 · Ctrl+R 닫기';
  } else if (formOpen) {
    hint = form?.busy
      ? 'Esc 닫기 (진행 중인 작업은 계속되고 결과는 대화에 표시)'
      : '↑↓·Tab 항목 이동 · 입력해서 고치기 · ←→ 선택 바꾸기 · Space 켜기/끄기 · Enter 다음/확인 · Ctrl+S 확인 · Esc 닫기';
  } else if (effortOpen) {
    hint = '↑↓ 선택 · Space 켜기/끄기 · Enter 저장 · Delete 기본값으로 · Esc 닫기';
  } else if (alertsOpen) hint = 'Esc·Enter·F2: 알림 닫기 · 상태줄의 알림을 다시 클릭해도 닫힘';
  else if (popup) {
    const more =
      popup.kind === 'argument' && editor.text.startsWith('/resume ') ? ' · Ctrl+R 전체' : '';
    hint = `↑↓ 선택 · Enter ${popup.kind === 'argument' ? '선택' : '실행'} · 클릭 · Tab 완성 · Esc 닫기${more}   (${popup.selected + 1}/${popup.items.length})`;
  } else if (view.below > 0) {
    hint = `↓ 아래 ${view.below}줄 · PgDn/휠로 내려가기`;
    hintTone = 'scroll';
  } else if (lines.some((l) => l.detail)) {
    hint = `${KEY_HINTS} (${expanded ? '접기' : '펼치기'})`;
  }
  if (notice) hint = notice;
  const hintText = truncateToWidth(hint, Math.max(1, columns - 1));
  props.footer?.set(hintTone === 'scroll' ? yellowText(hintText) : dimText(hintText));
  const working = activity.phase !== 'idle';
  const pulse = frame % 2 === 0;

  return (
    <Box flexDirection="column" height={height}>
      {header.map((text, i) => (
        <Text key={`sticky-${i}`} backgroundColor="gray" color="white" wrap="truncate">
          {text}
        </Text>
      ))}
      {shownRows.map((row, i) => {
        const span = selection ? selectedColumns(selection, shownTop + i) : null;
        if (!span || (selection && isEmptySelection(selection))) {
          return <RowView key={row.key} row={row} columns={columns} />;
        }
        // While selected, the row is drawn plain with the selected part reversed.
        const [a, b, c] = splitColumns(rowPlainText(row), span.from, span.to);
        return (
          <Text key={row.key} wrap="truncate">
            {a}
            <Text inverse>{b}</Text>
            {c || (a + b === '' ? ' ' : '')}
          </Text>
        );
      })}
      {blankRows > 0 ? <Box height={blankRows} /> : null}
      {/* Lists open upward over the conversation; the activity line, separator and input stay put. */}
      {approval && approvalShape ? (
        <ApprovalView
          pending={approval}
          selected={approvalSelected}
          columns={columns}
          layout={approvalShape}
          offset={shownApprovalOffset}
        />
      ) : null}
      {shownQuestion && questionShape ? (
        <QuestionView
          pending={shownQuestion}
          selected={questionSelected}
          columns={columns}
          layout={questionShape}
        />
      ) : null}
      {!approval && !shownQuestion && alertsOpen ? (
        <AlertsView alerts={alerts} columns={columns} />
      ) : null}
      {popup ? <PopupView popup={popup} columns={columns} /> : null}
      {effortRows.map((row, i) => (
        <Text key={`effort-${i}`} wrap="truncate" {...EFFORT_STYLE[row.tone]}>
          {row.text}
        </Text>
      ))}
      {dialog?.rows.map((row, i) => {
        // Content rows are "│ … │": the side borders keep the border color of the top and
        // bottom lines, and only the text between them takes the row's style.
        const framed =
          row.tone !== 'border' && row.text.startsWith('│ ') && row.text.endsWith(' │');
        if (!framed) {
          return (
            <Text key={`form-${i}`} wrap="truncate">
              {row.indent}
              <Text {...FORM_STYLE[row.tone]}>{row.text === '' ? ' ' : row.text}</Text>
            </Text>
          );
        }
        const inside = row.text.slice(2, -2);
        // The focused text field shows its caret the way the input line does (reverse video).
        const caret =
          dialog.cursor?.row === i ? dialog.cursor.column - textWidth(row.indent) - 2 : null;
        const [before, under, after] =
          caret === null ? [inside, '', ''] : splitColumns(inside, caret, caret + 1);
        return (
          <Text key={`form-${i}`} wrap="truncate">
            {row.indent}
            <Text {...FORM_STYLE.border}>{'│ '}</Text>
            <Text {...FORM_STYLE[row.tone]}>{before}</Text>
            {caret === null ? null : <Text inverse>{under === '' ? ' ' : under}</Text>}
            <Text {...FORM_STYLE[row.tone]}>{after}</Text>
            <Text {...FORM_STYLE.border}>{' │'}</Text>
          </Text>
        );
      })}
      {sessionRows.map((row, i) => (
        <Text key={`session-${i}`} wrap="truncate" {...BROWSER_STYLE[row.tone]}>
          {row.text === '' ? ' ' : row.text}
        </Text>
      ))}
      {queued.map((q, i) => (
        <Text key={`queue-${i}`} color="yellow" dimColor wrap="truncate">
          {q}
        </Text>
      ))}
      {/* What Blackbear is doing (or that it is idle), right above the input, apart from the
          conversation by a blank row. The command list takes its place while open. */}
      {listOpen ? null : <Text> </Text>}
      {listOpen ? null : (
        <Text wrap="truncate">
          <Text color="cyan" bold={working && pulse} dimColor={!working || !pulse}>
            {`${working ? (ACTIVITY_FRAMES[frame % ACTIVITY_FRAMES.length] ?? '✦') : '✧'} `}
          </Text>
          {shimmering ? (
            <ShimmerText text={activityLabel} step={shimmerStep} />
          ) : (
            <Text color={working ? 'cyan' : undefined} dimColor={!working}>
              {activityLabel}
            </Text>
          )}
          <Text color={working ? 'cyan' : undefined} dimColor>
            {activityDetail}
          </Text>
        </Text>
      )}
      {noticeLine(inputNotice, columns)}
      <EditorView
        state={editor}
        placeholder={question && answering ? '질문에 대한 답을 입력하세요' : ''}
        dimmed={false}
        hideCursor={formOpen}
      />
      <Text dimColor>{'─'.repeat(columns)}</Text>
      <Text wrap="truncate">
        {/* Mode first, colored by how much runs without a question. */}
        <Text color={MODE_COLOR[mode]} bold>
          {modeShown}
        </Text>
        {webOn ? <Text color="blueBright">{` ${webOn}`}</Text> : null}
        {unisolated ? <Text dimColor>{sep}</Text> : null}
        {unisolated ? (
          <Text color="red" bold>
            {unisolated}
          </Text>
        ) : null}
        {personalMark ? <Text dimColor>{sep}</Text> : null}
        {personalMark ? <Text color="yellow">{personalMark}</Text> : null}
        <Text dimColor>{sep}</Text>
        <Text color="cyan">{modelText}</Text>
        <Text color="cyan" dimColor={agent.reasoningEffort === undefined}>
          {` ${levelText}`}
        </Text>
        {cwdText ? <Text dimColor>{sep}</Text> : null}
        {cwdText ? <Text>{cwdText}</Text> : null}
        {titleText ? <Text dimColor>{sep}</Text> : null}
        {titleText ? <Text color="blue">{titleText}</Text> : null}
        <Text>{' '.repeat(gap)}</Text>
        {alertText ? (
          <Text
            color={alerts.unread > 0 ? 'yellow' : undefined}
            dimColor={alerts.unread === 0}
            bold={alerts.unread > 0}
          >
            {`${alertText}${alertGap}`}
          </Text>
        ) : null}
        {/* Right end: turns yellow, then red, as the conversation fills the context window. */}
        <Text
          {...(contextShown.level === 'ok'
            ? { dimColor: true }
            : { color: contextShown.level === 'full' ? 'red' : 'yellow', bold: true })}
        >
          {contextShown.text}
        </Text>
      </Text>
      {props.footer ? null : (
        <Text
          wrap="truncate"
          {...(hintTone === 'scroll' ? { color: 'yellow' } : { dimColor: true })}
        >
          {hintText}
        </Text>
      )}
    </Box>
  );
}
