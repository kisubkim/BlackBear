// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { TerminalSetupPlan, TerminalSetupPort } from '@blackbear/tui';

/**
 * `/terminal-setup`: makes Shift+Enter a line break. Programs on Windows
 * (through libuv) and most terminals receive Shift+Enter as a plain Enter, so
 * the terminal is told to send a line feed (what Ctrl+J and Ctrl+Enter send)
 * for Shift+Enter. Other programs in the same terminal then see Shift+Enter as
 * Ctrl+J (most shells treat it like Enter); the original file is backed up.
 */

/** What Shift+Enter sends after the setup: a line feed, Blackbear's newline key. */
const NEWLINE = '\n';
const WT_ACTION_ID = 'User.blackbear.shiftEnterNewline';

type Terminal = 'windows-terminal' | 'vscode';

export interface TerminalEnv {
  env: Record<string, string | undefined>;
  platform: NodeJS.Platform;
  home: string;
}

function detect(env: TerminalEnv['env']): Terminal | null {
  if (env['TERM_PROGRAM'] === 'vscode') return 'vscode';
  if (env['WT_SESSION']) return 'windows-terminal';
  return null;
}

/** settings.json of the Windows Terminal in use (store, preview or unpackaged install). */
function windowsTerminalSettings(env: TerminalEnv['env']): string | null {
  const local = env['LOCALAPPDATA'];
  if (!local) return null;
  const candidates = [
    join(
      local,
      'Packages',
      'Microsoft.WindowsTerminal_8wekyb3d8bbwe',
      'LocalState',
      'settings.json',
    ),
    join(
      local,
      'Packages',
      'Microsoft.WindowsTerminalPreview_8wekyb3d8bbwe',
      'LocalState',
      'settings.json',
    ),
    join(local, 'Microsoft', 'Windows Terminal', 'settings.json'),
  ];
  return candidates.find((p) => existsSync(p)) ?? null;
}

function vscodeKeybindings(t: TerminalEnv): string {
  if (t.platform === 'win32') {
    return join(
      t.env['APPDATA'] ?? join(t.home, 'AppData', 'Roaming'),
      'Code',
      'User',
      'keybindings.json',
    );
  }
  if (t.platform === 'darwin') {
    return join(t.home, 'Library', 'Application Support', 'Code', 'User', 'keybindings.json');
  }
  return join(
    t.env['XDG_CONFIG_HOME'] ?? join(t.home, '.config'),
    'Code',
    'User',
    'keybindings.json',
  );
}

const WT_SNIPPET = [
  '"actions" 배열에 추가:',
  '  { "command": { "action": "sendInput", "input": "\\n" }, "keys": "shift+enter" }',
];
const VSCODE_ENTRY = {
  key: 'shift+enter',
  command: 'workbench.action.terminal.sendSequence',
  args: { text: NEWLINE },
  when: 'terminalFocus',
};
const VSCODE_SNIPPET = [
  'keybindings.json 배열에 추가:',
  '  { "key": "shift+enter", "command": "workbench.action.terminal.sendSequence", "args": { "text": "\\n" }, "when": "terminalFocus" }',
];

/** Drops // and /* *\/ comments outside strings (VS Code's JSON with comments). */
export function stripJsonComments(text: string): string {
  let out = '';
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i] as string;
    if (inString) {
      out += c;
      if (c === '\\') {
        out += text[i + 1] ?? '';
        i++;
      } else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') {
      inString = true;
      out += c;
    } else if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      out += '\n';
    } else if (c === '/' && text[i + 1] === '*') {
      i += 2;
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++;
      i++;
    } else out += c;
  }
  return out;
}

interface WtAction {
  command?: unknown;
  keys?: unknown;
  id?: unknown;
}

/** What Shift+Enter may send for Blackbear to see a line break (keys.ts). */
const NEWLINE_INPUTS = [NEWLINE, '\x1b[13;2u', '\x1b[27;2;13~'];

/** Whether Shift+Enter is unbound, bound to a line break, or bound to something else. */
function wtShiftEnter(json: Record<string, unknown>): 'none' | 'newline' | 'other' {
  const actions = Array.isArray(json['actions']) ? (json['actions'] as WtAction[]) : [];
  const bindings = Array.isArray(json['keybindings']) ? (json['keybindings'] as WtAction[]) : [];
  const hit = [...actions, ...bindings].find(
    (a) => typeof a?.keys === 'string' && a.keys.toLowerCase() === 'shift+enter',
  );
  if (!hit) return 'none';
  const command = hit.command ?? actions.find((a) => hit.id && a?.id === hit.id)?.command;
  const c = command as { action?: unknown; input?: unknown } | undefined;
  return c?.action === 'sendInput' && NEWLINE_INPUTS.includes(String(c.input))
    ? 'newline'
    : 'other';
}

/** Windows Terminal settings with the Shift+Enter binding added (both settings layouts). */
export function addWindowsTerminalBinding(text: string): {
  text: string;
  changed: boolean;
  /** Shift+Enter is already bound to something else; left alone. */
  conflict?: boolean;
} {
  const json = JSON.parse(text) as Record<string, unknown>;
  const now = wtShiftEnter(json);
  if (now === 'newline') return { text, changed: false };
  if (now === 'other') return { text, changed: false, conflict: true };
  const command = { action: 'sendInput', input: NEWLINE };
  const actions = Array.isArray(json['actions']) ? (json['actions'] as unknown[]) : [];
  if (Array.isArray(json['keybindings'])) {
    // 1.21+: actions carry an id, key bindings point at it.
    actions.push({ command, id: WT_ACTION_ID });
    (json['keybindings'] as unknown[]).push({ id: WT_ACTION_ID, keys: 'shift+enter' });
  } else {
    actions.push({ command, keys: 'shift+enter' });
  }
  json['actions'] = actions;
  return { text: `${JSON.stringify(json, null, 4)}\n`, changed: true };
}

/** VS Code keybindings with the entry added; comments are kept (text is inserted). */
export function addVscodeBinding(text: string): { text: string; changed: boolean } {
  if (text.trim() === '') {
    return { text: `${JSON.stringify([VSCODE_ENTRY], null, 4)}\n`, changed: true };
  }
  const list = JSON.parse(stripJsonComments(text)) as unknown;
  if (!Array.isArray(list)) throw new Error('keybindings.json이 배열이 아닙니다');
  const bound = list.some(
    (k: { key?: unknown; command?: unknown }) =>
      typeof k?.key === 'string' &&
      k.key.toLowerCase() === 'shift+enter' &&
      k.command === VSCODE_ENTRY.command,
  );
  if (bound) return { text, changed: false };
  const end = text.lastIndexOf(']');
  if (end === -1) throw new Error('keybindings.json에서 배열 끝을 찾지 못했습니다');
  const entry = JSON.stringify(VSCODE_ENTRY, null, 4).replace(/\n/g, '\n    ');
  const before = text.slice(0, end).replace(/\s*$/, '');
  const sep = list.length > 0 ? ',' : '';
  return { text: `${before}${sep}\n    ${entry}\n${text.slice(end)}`, changed: true };
}

export function createTerminalSetupPort(t: TerminalEnv): TerminalSetupPort {
  const plan = async (): Promise<TerminalSetupPlan> => {
    const terminal = detect(t.env);
    if (terminal === 'windows-terminal') {
      const path = windowsTerminalSettings(t.env);
      if (!path) {
        return {
          status: 'manual',
          terminal: 'Windows Terminal',
          note: '설정 파일을 찾지 못했습니다.',
          snippet: WT_SNIPPET,
        };
      }
      try {
        const next = addWindowsTerminalBinding(await readFile(path, 'utf8'));
        if (next.conflict) {
          return {
            status: 'manual',
            terminal: 'Windows Terminal',
            path,
            note: 'Shift+Enter가 이미 다른 동작에 쓰이고 있어 바꾸지 않았습니다. 줄바꿈으로 쓰려면 그 설정을 아래처럼 바꾸세요.',
            snippet: WT_SNIPPET,
          };
        }
        const done = !next.changed;
        return {
          status: done ? 'done' : 'ready',
          terminal: 'Windows Terminal',
          path,
          snippet: WT_SNIPPET,
        };
      } catch {
        return {
          status: 'manual',
          terminal: 'Windows Terminal',
          path,
          note: '설정 파일을 읽지 못했습니다(주석이 있거나 형식이 다름). 직접 넣어 주세요.',
          snippet: WT_SNIPPET,
        };
      }
    }
    if (terminal === 'vscode') {
      const path = vscodeKeybindings(t);
      try {
        const text = existsSync(path) ? await readFile(path, 'utf8') : '';
        const done = !addVscodeBinding(text).changed;
        return {
          status: done ? 'done' : 'ready',
          terminal: 'VS Code',
          path,
          snippet: VSCODE_SNIPPET,
        };
      } catch {
        return {
          status: 'manual',
          terminal: 'VS Code',
          path,
          note: 'keybindings.json을 읽지 못했습니다. 직접 넣어 주세요.',
          snippet: VSCODE_SNIPPET,
        };
      }
    }
    return {
      status: 'unsupported',
      terminal: '알 수 없는 터미널',
      note: 'Windows Terminal과 VS Code 터미널만 자동으로 설정합니다. 다른 터미널은 Shift+Enter가 줄바꿈 문자(\\n, Ctrl+J)를 보내도록 설정하세요.',
      snippet: [],
    };
  };
  return {
    plan,
    apply: async () => {
      const p = await plan();
      if (p.status !== 'ready' || !p.path) return p;
      const text = existsSync(p.path) ? await readFile(p.path, 'utf8') : '';
      const next =
        p.terminal === 'VS Code' ? addVscodeBinding(text) : addWindowsTerminalBinding(text);
      if (!next.changed) return { ...p, status: 'done' };
      await mkdir(dirname(p.path), { recursive: true });
      const backup = `${p.path}.blackbear-backup`;
      if (text !== '') await copyFile(p.path, backup);
      await writeFile(p.path, next.text, 'utf8');
      return { ...p, status: 'applied', ...(text !== '' ? { backup } : {}) };
    },
  };
}
