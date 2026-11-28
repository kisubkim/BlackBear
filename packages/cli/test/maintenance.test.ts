// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadRuntime } from '@blackbear/engine';
import type { Io } from '@blackbear/engine';
import { main } from '../src/main.js';
import { configSettings, setConfig } from '../src/config-port.js';
import { createBackup, listBackups, restoreBackup } from '../src/maintenance.js';

/** An empty Blackbear home and a policy folder without a policy (a PC outside a company). */
function setup() {
  const root = mkdtempSync(join(tmpdir(), 'bb-maint-'));
  const home = join(root, 'home');
  const policyDir = join(root, 'system');
  mkdirSync(home, { recursive: true });
  mkdirSync(policyDir, { recursive: true });
  const systemPolicyPath = join(policyDir, 'policy.json');
  let out = '';
  let err = '';
  const io: Io = {
    stdout: { write: (t: string) => (out += t) },
    stderr: { write: (t: string) => (err += t) },
    stdinIsTty: false,
    env: { BLACKBEAR_HOME: home },
    cwd: root,
  };
  const run = async (...argv: string[]) => {
    out = '';
    err = '';
    const code = await main(argv, io, { systemPolicyPath });
    return { code, out, err };
  };
  const runtime = () => loadRuntime({}, io, { systemPolicyPath });
  return { root, home, policyDir, systemPolicyPath, run, runtime };
}

describe('blackbear personal (ADR 0033)', () => {
  it('is suggested without a company policy, turned on by the person, and shown', async () => {
    const h = setup();
    expect(h.runtime().notices.join('\n')).toContain('/personal on');
    expect((await h.run('personal')).out).toContain('개인 모드 꺼짐');
    const on = await h.run('personal', 'on');
    expect(on.code).toBe(0);
    expect(on.out).toContain('책임도 사용자에게');
    const rt = h.runtime();
    expect(rt.admin.source.personal).toBe(true);
    expect(rt.notices[0]).toContain('개인 모드');
    expect((await h.run('personal', 'status')).out).toContain('개인 모드 켜짐');
    expect((await h.run('policy', 'show')).code).toBe(0);
    const off = await h.run('personal', 'off');
    expect(off.out).toContain('껐습니다');
    expect(existsSync(join(h.home, 'personal-policy.json.off'))).toBe(true);
    expect(h.runtime().admin.source.personal).toBeUndefined();
  });

  it('allows the servers the person already set up when turned on', async () => {
    const h = setup();
    writeFileSync(
      join(h.home, 'config.json'),
      JSON.stringify({
        provider: { baseUrl: 'http://127.0.0.1:11434/v1', model: 'gemma4:12b' },
        connections: { lab: { server: 'vllm', baseUrl: 'http://10.1.2.3:8000/v1' } },
      }),
    );
    const on = await h.run('personal', 'on');
    expect(on.out).toContain('설정에 있던 서버도 허용했습니다');
    const allowed = h.runtime().policy.network.allowedEndpoints.map((e) => `${e.host}:${e.port}`);
    expect(allowed).toEqual(expect.arrayContaining(['127.0.0.1:11434', '10.1.2.3:8000']));
  });

  it('cannot be turned on where a company manages the PC', async () => {
    const h = setup();
    writeFileSync(join(h.policyDir, 'no-personal-mode'), '');
    const on = await h.run('personal', 'on');
    expect(on.out).toContain('켤 수 없습니다');
    expect(existsSync(join(h.home, 'personal-policy.json'))).toBe(false);
    expect(h.runtime().notices.join('\n')).not.toContain('/personal on');
  });

  it('lets the person set update checks in their own policy', async () => {
    const h = setup();
    await h.run('personal', 'on');
    const rt = h.runtime();
    expect(() => setConfig(rt, {} as never, 'update', 'notify')).toThrow('미러 주소');
    expect(setConfig(rt, {} as never, 'update', 'notify https://files.example/bb')).toContain(
      '알림만',
    );
    const next = h.runtime();
    expect(next.policy.updates).toMatchObject({
      mode: 'notify',
      source: 'https://files.example/bb',
    });
    expect(configSettings(next).find((s) => s.key === 'update')?.label).toContain('개인 모드');
  });
});

describe('/config update under a company policy (ADR 0032)', () => {
  it('lowers automatic installs to notices and hides notices, never more', () => {
    const h = setup();
    writeFileSync(
      h.systemPolicyPath,
      JSON.stringify({
        schemaVersion: 3,
        updates: {
          mode: 'auto',
          source: 'https://files.example/bb',
          keys: [{ kid: 'corp', publicKey: 'A'.repeat(43) }],
        },
      }),
    );
    const rt = h.runtime();
    expect(rt.policy.updates.mode).toBe('auto');
    expect(() => setConfig(rt, {} as never, 'update', 'off')).toThrow('auto, notify, quiet');
    setConfig(rt, {} as never, 'update', 'notify');
    expect(h.runtime().policy.updates).toMatchObject({ mode: 'notify', notify: true });
    setConfig(rt, {} as never, 'update', 'quiet');
    expect(h.runtime().policy.updates).toMatchObject({ mode: 'notify', notify: false });
    setConfig(rt, {} as never, 'update', 'default');
    expect(h.runtime().policy.updates).toMatchObject({ mode: 'auto', notify: true });
  });
});

describe('backup and restore (ADR 0034)', () => {
  it('backs up the settings and the policy folder, and puts them back', async () => {
    const h = setup();
    writeFileSync(join(h.home, 'config.json'), JSON.stringify({ agent: { mode: 'plan' } }));
    writeFileSync(h.systemPolicyPath, JSON.stringify({ schemaVersion: 3 }));
    writeFileSync(join(h.policyDir, 'skills.zip'), Buffer.from([0x50, 0x4b, 3, 4, 0, 255]));
    const made = await h.run('backup');
    expect(made.code).toBe(0);
    expect(made.out).toContain('config.json');
    expect(made.out).toContain('policy.json, skills.zip');
    expect((await h.run('backup', 'list')).out).toContain('1. blackbear-backup-');

    // Things change remotely; then the backup is restored.
    writeFileSync(join(h.home, 'config.json'), JSON.stringify({ agent: { mode: 'manual' } }));
    writeFileSync(h.systemPolicyPath, JSON.stringify({ schemaVersion: 3, tools: { allowed: [] } }));
    writeFileSync(join(h.policyDir, 'skills.zip'), 'changed');
    const rt = h.runtime();
    const first = listBackups(rt)[0]?.path ?? '';
    const text = restoreBackup(rt, first);
    expect(text).toContain('복원 전 상태는 따로 백업');
    expect(JSON.parse(readFileSync(join(h.home, 'config.json'), 'utf8'))).toEqual({
      agent: { mode: 'plan' },
    });
    expect(readFileSync(h.systemPolicyPath, 'utf8')).toBe(JSON.stringify({ schemaVersion: 3 }));
    expect([...readFileSync(join(h.policyDir, 'skills.zip'))]).toEqual([0x50, 0x4b, 3, 4, 0, 255]);
    // The state before the restore was kept as the newest backup; the restored one is untouched.
    const after = listBackups(h.runtime());
    expect(after).toHaveLength(2);
    expect(after[1]?.path).toBe(first);
    expect(readFileSync(first, 'utf8')).toContain('\\"plan\\"');
  });

  it('refuses a file that is not a backup, or one with a broken setting', () => {
    const h = setup();
    const rt = h.runtime();
    const other = join(h.root, 'other.json');
    writeFileSync(other, '{"hello":1}');
    expect(() => restoreBackup(rt, other)).toThrow('흑곰 백업 파일이 아닙니다');
    const broken = join(h.root, 'broken.json');
    writeFileSync(
      broken,
      JSON.stringify({
        format: 'blackbear-backup',
        version: 1,
        createdAt: '',
        blackbear: '0',
        entries: [
          {
            scope: 'user',
            name: 'config.json',
            encoding: 'utf8',
            data: '{"agent":{"mode":"x"}}',
          },
        ],
      }),
    );
    expect(() => restoreBackup(rt, broken)).toThrow('올바르지 않습니다');
    const escape = join(h.root, 'escape.json');
    writeFileSync(
      escape,
      JSON.stringify({
        format: 'blackbear-backup',
        version: 1,
        createdAt: '',
        blackbear: '0',
        entries: [{ scope: 'user', name: '../evil.json', encoding: 'utf8', data: '{}' }],
      }),
    );
    expect(() => restoreBackup(rt, escape)).toThrow('모르는 항목');
    expect(createBackup(rt)).toContain('백업했습니다');
  });
});
