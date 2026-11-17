// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { main } from '../src/main.js';
import type { Io } from '@blackbear/engine';

function capture(home: string) {
  let out = '';
  let err = '';
  const io: Io = {
    stdout: { write: (t: string) => (out += t) },
    stderr: { write: (t: string) => (err += t) },
    stdinIsTty: false,
    env: { BLACKBEAR_HOME: home },
    cwd: home,
  };
  return { io, out: () => out, err: () => err };
}

describe('blackbear config check', () => {
  it('accepts a valid file and names what it sets', async () => {
    const home = mkdtempSync(join(tmpdir(), 'blackbear-cfg-'));
    writeFileSync(
      join(home, 'config.json'),
      JSON.stringify({
        provider: { baseUrl: 'http://10.0.0.5:8000/v1', model: 'qwen' },
        agent: { mode: 'auto-edit' },
      }),
    );
    const c = capture(home);
    expect(await main(['config', 'check', 'config.json'], c.io)).toBe(0);
    expect(c.out()).toContain('유효함');
    expect(c.out()).toContain('http://10.0.0.5:8000/v1');
  });

  it('lists the problems of an invalid file and of a file that is not JSON', async () => {
    const home = mkdtempSync(join(tmpdir(), 'blackbear-cfg-'));
    writeFileSync(join(home, 'bad.json'), JSON.stringify({ agent: { mode: 'fast' }, extra: 1 }));
    const c = capture(home);
    expect(await main(['config', 'check', 'bad.json'], c.io)).toBe(1);
    expect(c.err()).toContain('유효하지 않습니다');
    expect(c.err()).toContain('agent.mode');
    writeFileSync(join(home, 'broken.json'), '{');
    const d = capture(home);
    expect(await main(['config', 'check', 'broken.json'], d.io)).toBe(1);
    expect(d.err()).toContain('JSON이 아닙니다');
    expect(await main(['config', 'check'], capture(home).io)).toBe(2);
  });
});
