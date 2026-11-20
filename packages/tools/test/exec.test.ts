// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BUILTIN_SENSITIVE_PATTERNS, SensitivePathMatcher } from '@blackbear/policy';
import type { ExecutionPolicy } from '@blackbear/policy';
import {
  APPCONTAINER_CS,
  APPCONTAINER_FORWARDER_CS,
  APPCONTAINER_PS1,
  BRIDGE_PY,
  HostAnswerer,
  appContainerName,
  createExecRunner,
  decodeWindowsOutput,
  runCommandTool,
  sandboxScript,
  shQuote,
  toWslPath,
} from '@blackbear/tools';
import type { ExecRequest, ExecRunner, ToolContext } from '@blackbear/tools';

const files = new SensitivePathMatcher(BUILTIN_SENSITIVE_PATTERNS);
const policy = (over: Partial<ExecutionPolicy> = {}): ExecutionPolicy => ({
  shell: 'enabled',
  untrustedTools: 'disabled',
  isolations: ['wsl', 'linux', 'none'],
  isolation: 'linux',
  sandbox: { writable: ['.'], gitWritable: false, showHome: false, readable: [] },
  network: { mode: 'deny-all', allow: [], hostPorts: [], unlisted: 'deny' },
  ...over,
});
const signal = new AbortController().signal;

describe('sandbox script', () => {
  it('cuts the network, hides home, keeps .git read-only and masks sensitive files', () => {
    const script = sandboxScript({
      policy: policy(),
      workspace: '/mnt/d/work',
      hidden: [
        { path: '.env', dir: false },
        { path: 'keys/.ssh', dir: true },
      ],
      gitExists: true,
      runDir: '/tmp/run',
    });
    expect(script).toContain('--unshare-net');
    expect(script).toContain('--clearenv');
    expect(script).toContain("--bind '/mnt/d/work' '/mnt/d/work'");
    expect(script).toContain("--ro-bind '/mnt/d/work/.git' '/mnt/d/work/.git'");
    expect(script).toContain("--ro-bind /dev/null '/mnt/d/work/.env'");
    expect(script).toContain("--tmpfs '/mnt/d/work/keys/.ssh'");
    expect(script).toContain('--tmpfs /home');
    expect(script).not.toContain('bridge.py');
    // The command comes from a file, never from the command line.
    expect(script).toContain("CMD=$(cat '/tmp/run/command.sh')");
  });

  it('starts the bridge and sets the proxy for an allowlist', () => {
    const script = sandboxScript({
      policy: policy({
        network: {
          mode: 'allowlist',
          allow: [{ host: 'example.com', ports: [443] }],
          hostPorts: [8000],
          unlisted: 'deny',
        },
      }),
      workspace: '/w',
      hidden: [],
      gitExists: false,
      runDir: '/tmp/run',
    });
    expect(script).toContain('--unshare-net');
    expect(script).toContain('outside "$SOCKDIR/s"');
    expect(script).toContain('"hostPorts":[8000]');
    expect(script).toContain('--setenv HTTPS_PROXY http://127.0.0.1:3128');
    expect(script).toContain('inside /run/bb/net/s 8000');
    expect(script).not.toContain('askDir');
  });

  it('tells the bridge where to ask about unlisted hosts, outside the isolation (ADR 0021 §3)', () => {
    const script = sandboxScript({
      policy: policy({
        network: { mode: 'allowlist', allow: [], hostPorts: [], unlisted: 'ask' },
      }),
      workspace: '/w',
      hidden: [],
      gitExists: false,
      runDir: '/tmp/run',
      ask: { dir: '/tmp/run/ask', nonce: 'n0nce' },
    });
    expect(script).toContain('"askDir":"/tmp/run/ask","nonce":"n0nce"');
    // Only the bridge file is bound into the isolation, never the run folder with the ask files.
    expect(script).not.toMatch(/--bind[^\n]*'\/tmp\/run'/);
    expect(script).not.toMatch(/--bind[^\n]*\/tmp\/run\/ask/);
  });

  it('binds only the writable folders and can show home or allow .git', () => {
    const script = sandboxScript({
      policy: policy({
        sandbox: { writable: ['src', './test/'], gitWritable: true, showHome: true, readable: [] },
      }),
      workspace: '/w',
      hidden: [],
      gitExists: true,
      runDir: '/r',
    });
    expect(script).toContain("--ro-bind '/w' '/w'");
    expect(script).toContain("--bind-try '/w/src' '/w/src'");
    expect(script).toContain("--bind-try '/w/test' '/w/test'");
    expect(script).not.toContain("'/w/.git'");
    expect(script).toContain('--ro-bind-try "$HOME" "$HOME"');
  });

  it('quotes for bash and converts Windows paths', () => {
    expect(shQuote("it's")).toBe(`'it'"'"'s'`);
    expect(toWslPath('D:\\AI_dev\\Claude\\x')).toBe('/mnt/d/AI_dev/Claude/x');
    expect(toWslPath('C:\\')).toBe('/mnt/c');
  });

  it('reads Windows console output in the system code page when it is not UTF-8', () => {
    expect(decodeWindowsOutput(Buffer.from('한글', 'utf8'))).toBe('한글');
    expect(decodeWindowsOutput(Buffer.from([0xc7, 0xd1, 0xb1, 0xdb]))).toBe('한글'); // CP949
  });
});

describe('asking about unlisted hosts (ADR 0021 §3)', () => {
  const tick = () => new Promise((r) => setTimeout(r, 250));

  it('answers questions that carry the nonce and refuses the rest without asking', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'blackbear-ask-'));
    const asked: string[] = [];
    const answerer = new HostAnswerer(dir, 'secret-nonce', (host, port) => {
      asked.push(`${host}:${port}`);
      return Promise.resolve(host === 'registry.example.org');
    });
    const q = (n: number, body: object) =>
      writeFileSync(join(dir, `q-${n}.json`), JSON.stringify(body));
    q(1, { host: 'registry.example.org', port: 443, nonce: 'secret-nonce' });
    q(2, { host: 'evil.example.net', port: 443, nonce: 'secret-nonce' });
    q(3, { host: 'registry.example.org', port: 443, nonce: 'guessed' });
    q(4, { host: 'bad host;rm', port: 443, nonce: 'secret-nonce' });
    q(5, { host: 'x.example', port: 70000, nonce: 'secret-nonce' });
    for (let i = 0; i < 20 && !existsSync(join(dir, 'a-5')); i++) await tick();
    await answerer.stop();
    const answer = (n: number) => readFileSync(join(dir, `a-${n}`), 'utf8');
    expect(answer(1)).toBe('secret-nonce allow');
    expect(answer(2)).toBe('secret-nonce deny');
    expect(answer(3)).toBe('secret-nonce deny');
    expect(answer(4)).toBe('secret-nonce deny');
    expect(answer(5)).toBe('secret-nonce deny');
    // Only well-formed questions with the nonce reached the person.
    expect(asked).toEqual(['registry.example.org:443', 'evil.example.net:443']);
  });

  it('closes an open question when the command ends', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'blackbear-ask-'));
    let seen: AbortSignal | undefined;
    const answerer = new HostAnswerer(
      dir,
      'n',
      (_h, _p, s) =>
        new Promise<boolean>((resolve) => {
          seen = s;
          s.addEventListener('abort', () => resolve(false));
        }),
    );
    writeFileSync(
      join(dir, 'q-1.json'),
      JSON.stringify({ host: 'a.example', port: 443, nonce: 'n' }),
    );
    for (let i = 0; i < 20 && seen === undefined; i++) await tick();
    await answerer.stop();
    expect(seen?.aborted).toBe(true);
    expect(readFileSync(join(dir, 'a-1'), 'utf8')).toBe('n deny');
  });

  const python = ['python3', 'python'].find(
    (p) => spawnSync(p, ['--version'], { encoding: 'utf8' }).status === 0,
  );

  it.skipIf(python === undefined)(
    'works with the bridge itself: asks once per host and keeps the answer',
    async () => {
      const dir = mkdtempSync(join(tmpdir(), 'blackbear-ask-'));
      const bridge = join(dir, 'bridge.py');
      writeFileSync(bridge, BRIDGE_PY);
      const askDir = join(dir, 'ask');
      mkdirSync(askDir);
      const asked: string[] = [];
      const answerer = new HostAnswerer(askDir, 'nn', (host, port) => {
        asked.push(`${host}:${port}`);
        return Promise.resolve(host === 'allowed.example');
      });
      const code = [
        'import importlib.util, sys',
        `spec = importlib.util.spec_from_file_location('bridge', sys.argv[1])`,
        'm = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)',
        `a = m.Asker({'askDir': sys.argv[2], 'nonce': 'nn'})`,
        `rules = [{'host': 'listed.example', 'ports': [443]}]`,
        `print(m.permitted(rules, a, 'listed.example', 443), m.permitted(rules, a, 'Allowed.Example.', 443), m.permitted(rules, a, 'allowed.example', 443), m.permitted(rules, a, 'other.example', 443), m.permitted(rules, a, 'bad host', 443))`,
      ].join('\n');
      const out = await new Promise<string>((resolve) => {
        const child = spawn(python ?? 'python3', ['-c', code, bridge, askDir], {
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        let text = '';
        child.stdout.on('data', (c: Buffer) => (text += c.toString()));
        child.stderr.on('data', (c: Buffer) => (text += c.toString()));
        child.on('close', () => resolve(text.trim()));
      });
      await answerer.stop();
      expect(out).toBe('True True True False False');
      // Listed hosts and a host already answered are not asked again.
      expect(asked).toEqual(['allowed.example:443', 'other.example:443']);
    },
    20_000,
  );
});

describe('runner without isolation (this machine)', () => {
  const ws = mkdtempSync(join(tmpdir(), 'blackbear-exec-'));
  const runner = createExecRunner(policy({ isolation: 'none' }), { files }) as ExecRunner;

  it('is not created when execution is off', () => {
    expect(createExecRunner(policy({ shell: 'disabled' }), { files })).toBeNull();
    expect(createExecRunner(policy({ isolation: null }), { files })).toBeNull();
  });

  it('says it is not isolated', () => {
    expect(runner.level).toBe('L0');
    expect(runner.label).toContain('격리 없음');
  });

  it('runs a command in the workspace and returns its output and exit code', async () => {
    writeFileSync(join(ws, 'hello.txt'), 'hello from file\n');
    const command =
      process.platform === 'win32' ? 'type hello.txt & exit /b 3' : 'cat hello.txt; exit 3';
    const result = await runner.run({ command, cwd: ws, timeoutMs: 20_000, signal });
    expect(result.output).toContain('hello from file');
    expect(result.exitCode).toBe(3);
  });

  it('keeps the head and tail of a long output', async () => {
    const result = await runner.run({
      command: `node -e "process.stdout.write('A'.repeat(100000) + 'END')"`,
      cwd: ws,
      timeoutMs: 20_000,
      signal,
    });
    expect(result.truncated).toBe(true);
    expect(result.outputBytes).toBe(100_003);
    expect(result.output.endsWith('END')).toBe(true);
    expect(result.output).toContain('바이트 생략');
  });

  it('stops a command at the time limit', async () => {
    const result = await runner.run({
      command: `node -e "setTimeout(() => {}, 30000)"`,
      cwd: ws,
      timeoutMs: 500,
      signal,
    });
    expect(result.timedOut).toBe(true);
    expect(result.durationMs).toBeLessThan(15_000);
  });
});

describe('run_command tool', () => {
  const ws = mkdtempSync(join(tmpdir(), 'blackbear-runcmd-'));
  const fake = (level: 'L0' | 'L2'): ExecRunner => ({
    isolation: level === 'L0' ? 'none' : 'wsl',
    level,
    label: level === 'L0' ? '격리 없음 · 네트워크 제한 없음' : 'WSL 격리 · 네트워크 차단',
    probe: () => Promise.resolve({ ok: true, detail: 'ok' }),
    run: (r) =>
      Promise.resolve({
        exitCode: 0,
        output: `ran: ${r.command}`,
        outputBytes: 10,
        truncated: false,
        durationMs: 5,
        timedOut: false,
        cancelled: false,
      }),
  });
  const ctx = (exec?: ExecRunner): ToolContext => ({
    signal,
    workspaceRoot: ws,
    files,
    opId: 'op',
    ...(exec ? { exec } : {}),
  });

  it('shows the command, place and level for approval, then runs it', async () => {
    const prepared = await runCommandTool.prepare?.({ command: 'npm test' }, ctx(fake('L2')));
    expect(prepared?.details?.lines).toEqual(
      expect.arrayContaining(['  npm test', '실행 위치: WSL 격리 · 네트워크 차단 (L2)']),
    );
    expect(await prepared?.run()).toContain('ran: npm test');
    expect(prepared?.outcome).toMatchObject({ exitCode: 0, commandHash: expect.any(String) });
  });

  it('warns plainly when the command runs without isolation', async () => {
    const prepared = await runCommandTool.prepare?.({ command: 'dir' }, ctx(fake('L0')));
    expect(prepared?.details?.title).toContain('격리 없음');
    expect(prepared?.details?.lines.join('\n')).toContain('파일·네트워크 제한이 없습니다');
  });

  it('refuses without a runner and with bad arguments', async () => {
    await expect(runCommandTool.prepare?.({ command: 'ls' }, ctx())).rejects.toThrow(
      '실행할 수 있는 위치',
    );
    await expect(runCommandTool.prepare?.({ command: ' ' }, ctx(fake('L2')))).rejects.toThrow(
      'command',
    );
  });
});

/** WSL with bubblewrap on this machine (the developer PC); skipped elsewhere. */
function wslWithBwrap(): boolean {
  if (process.platform !== 'win32') return false;
  const probe = spawnSync('wsl.exe', ['--exec', 'bash', '-c', 'command -v bwrap'], {
    encoding: 'utf8',
    timeout: 20_000,
    windowsHide: true,
  });
  return probe.status === 0 && probe.stdout.includes('bwrap');
}

describe.runIf(wslWithBwrap())('WSL isolation (live)', () => {
  const ws = mkdtempSync(join(tmpdir(), 'blackbear-wsl-'));
  mkdirSync(join(ws, '.git'));
  writeFileSync(join(ws, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  writeFileSync(join(ws, '.env'), 'TOKEN=secret-live-test\n');
  const runner = createExecRunner(policy({ isolation: 'wsl' }), { files }) as ExecRunner;
  const run = (command: string) => runner.run({ command, cwd: ws, timeoutMs: 60_000, signal });

  it('passes its own check (outside network cut off)', async () => {
    expect(await runner.probe()).toMatchObject({ ok: true });
  }, 60_000);

  it('blocks the network, .git writes, sensitive files and Windows programs', async () => {
    const result = await run(
      [
        'timeout 3 bash -c "echo > /dev/tcp/1.1.1.1/443" 2>/dev/null && echo NET-OPEN || echo NET-BLOCKED',
        'echo x > .git/HEAD 2>/dev/null && echo GIT-WRITTEN || echo GIT-READONLY',
        'grep -q secret-live-test .env 2>/dev/null && echo ENV-READ || echo ENV-HIDDEN',
        'cmd.exe /c echo x >/dev/null 2>&1 && echo WIN-RAN || echo WIN-BLOCKED',
        'echo ok > written.txt && echo WS-WRITE',
      ].join('; '),
    );
    expect(result.output).toContain('NET-BLOCKED');
    expect(result.output).toContain('GIT-READONLY');
    expect(result.output).toContain('ENV-HIDDEN');
    expect(result.output).toContain('WIN-BLOCKED');
    expect(result.output).toContain('WS-WRITE');
  }, 60_000);
});

describe('AppContainer', () => {
  it('uses one container per workspace', () => {
    const a = appContainerName('D:\\work\\a');
    expect(a).toMatch(/^Blackbear\.[0-9a-f]{16}$/);
    expect(appContainerName('d:\\WORK\\a')).toBe(a); // same folder, any case
    expect(appContainerName('D:\\work\\b')).not.toBe(a);
  });

  it('withholds access instead of relying on deny entries', () => {
    // Windows does not apply deny entries to the container SID (found in the PoC).
    expect(APPCONTAINER_PS1).not.toMatch(/\/deny/);
    expect(APPCONTAINER_PS1).toContain('/inheritance:d');
    expect(APPCONTAINER_PS1).toContain("Withhold $git '(OI)(CI)RX'");
  });

  it("applies the network allowlist, but cannot pass this PC's ports (ADR 0021 §4.3)", () => {
    const label = (hostPorts: number[], unlisted: 'deny' | 'ask') =>
      createExecRunner(
        policy({
          isolation: 'appcontainer',
          network: {
            mode: 'allowlist',
            allow: [{ host: 'example.com', ports: [443] }],
            hostPorts,
            unlisted,
          },
        }),
        { files },
      )?.label;
    expect(label([], 'deny')).toBe('AppContainer 격리 · 네트워크: 허용 목록(호스트 1곳)');
    expect(label([5432], 'ask')).toBe(
      'AppContainer 격리 · 네트워크: 허용 목록(호스트 1곳, 목록 밖은 물음, 이 PC 포트 전달은 AppContainer 미지원)',
    );
    // The forwarder inside only passes connections on; the deciding proxy is outside.
    expect(APPCONTAINER_FORWARDER_CS).not.toContain('Permitted');
    expect(APPCONTAINER_CS).toContain('new SecurityIdentifier(Sid(name))');
    expect(APPCONTAINER_CS).not.toContain('S-1-15-2-1');
  });
});

describe.runIf(process.platform === 'win32')('AppContainer isolation (live)', () => {
  const ws = mkdtempSync(join(tmpdir(), 'blackbear-ac-'));
  mkdirSync(join(ws, '.git'));
  writeFileSync(join(ws, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  writeFileSync(join(ws, '.env'), 'TOKEN=secret-ac-test\n');
  const runner = createExecRunner(policy({ isolation: 'appcontainer' }), { files }) as ExecRunner;

  it('passes its own check and blocks .env, .git writes and files outside', async () => {
    expect(await runner.probe()).toMatchObject({ ok: true });
    const outside = join(tmpdir(), `blackbear-ac-outside-${process.pid}.txt`);
    const result = await runner.run({
      command: [
        'type .env',
        'echo y> .git\\HEAD',
        `echo y> "${outside}"`,
        'echo ok> written.txt',
      ].join(' & '),
      cwd: ws,
      timeoutMs: 60_000,
      signal,
    });
    // Judged by the files themselves: cmd's exit codes after a failed redirection are unreliable.
    expect(result.output).not.toContain('secret-ac-test');
    expect(readFileSync(join(ws, '.git', 'HEAD'), 'utf8')).toBe('ref: refs/heads/main\n');
    expect(existsSync(outside)).toBe(false);
    expect(readFileSync(join(ws, 'written.txt'), 'utf8')).toContain('ok');
  }, 90_000);

  it('runs Windows PowerShell in the workspace, still without .env, and removes the drive letter', async () => {
    const script = [
      "Set-Content ps.txt 'from-ps'",
      "'files=' + ((Get-ChildItem -Name | Sort-Object) -join ',')",
      "'up=' + ((Get-ChildItem .. -Name | Sort-Object) -join ',')",
      "try { Get-Content .env -ErrorAction Stop } catch { 'env=denied' }",
    ].join('; ');
    const encoded = Buffer.from(script, 'utf16le').toString('base64');
    const result = await runner.run({
      command: `powershell -NoProfile -NonInteractive -EncodedCommand ${encoded}`,
      cwd: ws,
      timeoutMs: 60_000,
      signal,
    });
    expect(readFileSync(join(ws, 'ps.txt'), 'utf8')).toContain('from-ps');
    expect(result.output).toContain('ps.txt');
    // ".." stays at the workspace root: nothing above it is listed.
    expect(result.output).toMatch(/up=.*ps\.txt/);
    expect(result.output).toContain('env=denied');
    expect(result.output).not.toContain('secret-ac-test');
    // The letter given to the workspace for the run is gone.
    const subst = spawnSync('subst', [], { encoding: 'utf8' }).stdout;
    expect(subst).not.toContain(ws);
  }, 90_000);

  it('gives the workspace a letter from R down (not Z), or one the admin names', async () => {
    const where = async (): Promise<string> => {
      const result = await runner.run({
        command: 'powershell -NoProfile -NonInteractive -Command "(Get-Location).Path"',
        cwd: ws,
        timeoutMs: 60_000,
        signal,
      });
      return /^([A-Z]):\\/m.exec(result.output)?.[1] ?? result.output;
    };
    const free = (c: string): boolean => !existsSync(`${c}:\\`);
    const first = 'RQPONMLKJIHGFED'.split('').find(free);
    expect(await where()).toBe(first);
    const named = 'PONM'.split('').find(free);
    process.env['BLACKBEAR_APPCONTAINER_DRIVES'] = named;
    try {
      expect(await where()).toBe(named);
    } finally {
      delete process.env['BLACKBEAR_APPCONTAINER_DRIVES'];
    }
  }, 120_000);

  it('reaches listed hosts through the proxy and refuses or asks for the rest (ADR 0021 §4.3)', async () => {
    const serve = (body: string) =>
      new Promise<Server>((resolve) => {
        const s = createServer((_req, res) => res.end(body));
        s.listen(0, '127.0.0.1', () => resolve(s));
      });
    const listed = await serve('LISTED-OK');
    const unlisted = await serve('UNLISTED-OK');
    const pL = (listed.address() as AddressInfo).port;
    const pU = (unlisted.address() as AddressInfo).port;
    const netWs = mkdtempSync(join(tmpdir(), 'blackbear-ac-net-'));
    const curl = (port: number, flag = '') =>
      `curl.exe -s -f ${flag} --max-time 15 --noproxy "" -x %HTTP_PROXY% http://127.0.0.1:${port}/ || echo REFUSED-${port}`;
    const command = [
      curl(pL),
      'echo.',
      curl(pL, '-p'), // CONNECT tunnel
      'echo.',
      curl(pU),
      'echo.',
      `curl.exe -s -f --max-time 5 http://127.0.0.1:${pL}/ || echo DIRECT-BLOCKED`,
    ].join(' & ');
    const runWith = (unlisted: 'deny' | 'ask', askHost?: ExecRequest['askHost']) =>
      (
        createExecRunner(
          policy({
            isolation: 'appcontainer',
            network: {
              mode: 'allowlist',
              allow: [{ host: '127.0.0.1', ports: [pL] }],
              hostPorts: [],
              unlisted,
            },
          }),
          { files },
        ) as ExecRunner
      ).run({
        command,
        cwd: netWs,
        timeoutMs: 120_000,
        signal,
        ...(askHost ? { askHost } : {}),
      });
    try {
      const refused = await runWith('deny');
      expect(refused.output.match(/LISTED-OK/g)).toHaveLength(2);
      expect(refused.output).toContain(`REFUSED-${pU}`);
      expect(refused.output).not.toContain('UNLISTED-OK');
      expect(refused.output).toContain('DIRECT-BLOCKED');

      const asked: string[] = [];
      const allowed = await runWith('ask', (host, port) => {
        asked.push(`${host}:${port}`);
        return Promise.resolve(true);
      });
      expect(allowed.output).toContain('UNLISTED-OK');
      expect(allowed.output).toContain('DIRECT-BLOCKED');
      expect(asked).toEqual([`127.0.0.1:${pU}`]);
    } finally {
      listed.close();
      unlisted.close();
    }
  }, 240_000);
});
