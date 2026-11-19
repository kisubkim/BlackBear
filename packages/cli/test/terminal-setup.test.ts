// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  addVscodeBinding,
  addWindowsTerminalBinding,
  createTerminalSetupPort,
} from '../src/terminal-setup.js';

describe('/terminal-setup (Shift+Enter as a line break)', () => {
  it('adds a sendInput action to Windows Terminal settings, in both layouts, once', () => {
    const old = addWindowsTerminalBinding(JSON.stringify({ profiles: {}, actions: [] }));
    expect(old.changed).toBe(true);
    expect(JSON.parse(old.text).actions).toEqual([
      { command: { action: 'sendInput', input: '\n' }, keys: 'shift+enter' },
    ]);
    expect(addWindowsTerminalBinding(old.text).changed).toBe(false);

    const split = addWindowsTerminalBinding(JSON.stringify({ actions: [], keybindings: [] }));
    const json = JSON.parse(split.text);
    expect(json.keybindings).toEqual([
      { id: 'User.blackbear.shiftEnterNewline', keys: 'shift+enter' },
    ]);
    expect(json.actions[0].id).toBe('User.blackbear.shiftEnterNewline');
    expect(addWindowsTerminalBinding(split.text).changed).toBe(false);

    // A kitty-style binding already counts; a binding to anything else is left alone.
    const kitty = {
      actions: [{ command: { action: 'sendInput', input: '\x1b[13;2u' }, id: 'Me.ShiftEnter' }],
      keybindings: [{ id: 'Me.ShiftEnter', keys: 'shift+enter' }],
    };
    expect(addWindowsTerminalBinding(JSON.stringify(kitty)).changed).toBe(false);
    const other = { actions: [{ command: 'copy', keys: 'shift+enter' }] };
    expect(addWindowsTerminalBinding(JSON.stringify(other))).toMatchObject({
      changed: false,
      conflict: true,
    });
  });

  it('inserts into VS Code keybindings and keeps the comments', () => {
    const text =
      '// Place your key bindings in this file\n[\n    { "key": "ctrl+k", "command": "x" }\n]\n';
    const next = addVscodeBinding(text);
    expect(next.changed).toBe(true);
    expect(next.text).toContain('// Place your key bindings');
    const list = JSON.parse(next.text.replace(/^\/\/.*$/m, ''));
    expect(list).toHaveLength(2);
    expect(list[1]).toMatchObject({
      key: 'shift+enter',
      args: { text: '\n' },
      when: 'terminalFocus',
    });
    expect(addVscodeBinding(next.text).changed).toBe(false);
    expect(JSON.parse(addVscodeBinding('').text)).toHaveLength(1);
    expect(JSON.parse(addVscodeBinding('[]').text.replace(/^\/\/.*$/m, ''))).toHaveLength(1);
  });

  it('finds the Windows Terminal settings, backs them up and applies; comments mean by hand', async () => {
    const local = mkdtempSync(join(tmpdir(), 'bb-wt-'));
    const dir = join(local, 'Packages', 'Microsoft.WindowsTerminal_8wekyb3d8bbwe', 'LocalState');
    mkdirSync(dir, { recursive: true });
    const path = join(dir, 'settings.json');
    writeFileSync(path, JSON.stringify({ actions: [] }));
    const port = createTerminalSetupPort({
      env: { WT_SESSION: 'x', LOCALAPPDATA: local },
      platform: 'win32',
      home: local,
    });
    expect((await port.plan()).status).toBe('ready');
    const applied = await port.apply();
    expect(applied.status).toBe('applied');
    expect(readFileSync(`${path}.blackbear-backup`, 'utf8')).toBe(JSON.stringify({ actions: [] }));
    expect(readFileSync(path, 'utf8')).toContain('shift+enter');
    expect((await port.plan()).status).toBe('done');

    writeFileSync(path, '{ // comment\n "actions": [] }');
    expect((await port.plan()).status).toBe('manual');
  });

  it('creates VS Code keybindings when missing, and says when the terminal is unknown', async () => {
    const home = mkdtempSync(join(tmpdir(), 'bb-vsc-'));
    const port = createTerminalSetupPort({
      env: { TERM_PROGRAM: 'vscode', APPDATA: home },
      platform: 'win32',
      home,
    });
    expect((await port.apply()).status).toBe('applied');
    const path = join(home, 'Code', 'User', 'keybindings.json');
    expect(JSON.parse(readFileSync(path, 'utf8'))[0].key).toBe('shift+enter');
    expect(existsSync(`${path}.blackbear-backup`)).toBe(false);
    const unknown = createTerminalSetupPort({ env: {}, platform: 'linux', home });
    expect((await unknown.plan()).status).toBe('unsupported');
  });
});
