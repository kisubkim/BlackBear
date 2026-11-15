// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ISOLATION_LABEL, ISOLATION_LEVEL } from '@blackbear/policy';
import type { ExecutionPolicy, Isolation, SensitivePathMatcher } from '@blackbear/policy';
import { BRIDGE_PY } from './bridge.js';
import { APPCONTAINER_CS, APPCONTAINER_FORWARDER_CS, APPCONTAINER_PS1 } from './appcontainer.js';

/**
 * Runs commands where the policy says (ADR 0006): isolated with bubblewrap
 * inside WSL or on Linux (L2), or directly on this machine (L0, "none").
 * This module is the only place in Blackbear that starts processes (lint rule).
 */

export interface ExecRequest {
  command: string;
  /** Absolute workspace folder on this machine. */
  cwd: string;
  timeoutMs: number;
  signal: AbortSignal;
  /**
   * Asks whether the command may reach a host outside the allowlist (ADR 0021
   * §3). Used only when the policy says "ask" for unlisted hosts; without it
   * those hosts are refused.
   */
  askHost?: (host: string, port: number, signal: AbortSignal) => Promise<boolean>;
}

export interface ExecResult {
  exitCode: number | null;
  /** Standard output and error, interleaved, capped (head and tail kept). */
  output: string;
  outputBytes: number;
  truncated: boolean;
  durationMs: number;
  timedOut: boolean;
  cancelled: boolean;
}

export type ProbeResult = { ok: true; detail: string } | { ok: false; reason: string };

export interface ExecRunner {
  readonly isolation: Isolation;
  readonly level: 'L0' | 'L2';
  /** One line for screens: where and with which network commands run. */
  readonly label: string;
  /** Checks that the isolation really works here (network cut off), once per runner. */
  probe(): Promise<ProbeResult>;
  run(request: ExecRequest): Promise<ExecResult>;
}

const OUTPUT_HEAD = 16 * 1024;
const OUTPUT_TAIL = 48 * 1024;
const SCAN_MAX_ENTRIES = 20_000;
const PROBE_TIMEOUT_MS = 30_000;

/** Keeps the first and last part of a long output. */
class OutputBuffer {
  private head: Buffer[] = [];
  private headBytes = 0;
  private tail: Buffer[] = [];
  private tailBytes = 0;
  total = 0;

  push(chunk: Buffer): void {
    this.total += chunk.length;
    if (this.headBytes < OUTPUT_HEAD) {
      const take = chunk.subarray(0, OUTPUT_HEAD - this.headBytes);
      this.head.push(take);
      this.headBytes += take.length;
      chunk = chunk.subarray(take.length);
    }
    if (chunk.length === 0) return;
    this.tail.push(chunk);
    this.tailBytes += chunk.length;
    while (this.tailBytes - (this.tail[0]?.length ?? 0) >= OUTPUT_TAIL) {
      this.tailBytes -= this.tail.shift()?.length ?? 0;
    }
  }

  text(decode: (bytes: Buffer) => string = (b) => b.toString('utf8')): {
    output: string;
    truncated: boolean;
  } {
    const head = decode(Buffer.concat(this.head));
    const tailBuf = Buffer.concat(this.tail);
    // The tail buffer may hold a little more than OUTPUT_TAIL; only its last part is shown.
    const tailKept = Math.min(tailBuf.length, OUTPUT_TAIL);
    const tail = decode(tailBuf.subarray(tailBuf.length - tailKept));
    const omitted = this.total - this.headBytes - tailKept;
    if (omitted <= 0) return { output: head + tail, truncated: false };
    return {
      output: `${head}\n…(${omitted}바이트 생략)…\n${tail}`,
      truncated: true,
    };
  }
}

const strictUtf8 = new TextDecoder('utf-8', { fatal: true });
const cp949 = new TextDecoder('euc-kr');

/**
 * Windows console programs write in the system code page (CP949 on Korean
 * Windows) while others (git, node) write UTF-8: text that is not valid
 * UTF-8 is read as CP949.
 */
export function decodeWindowsOutput(bytes: Buffer): string {
  try {
    return strictUtf8.decode(bytes);
  } catch {
    return cp949.decode(bytes);
  }
}

/** Single-quotes a string for bash. */
export function shQuote(value: string): string {
  return `'${value.replaceAll("'", `'"'"'`)}'`;
}

/** `D:\work\x` → `/mnt/d/work/x` (WSL's default automount root). */
export function toWslPath(windowsPath: string): string {
  const match = /^([A-Za-z]):[\\/]?(.*)$/.exec(windowsPath);
  if (!match) throw new Error(`WSL 경로로 바꿀 수 없는 경로입니다: ${windowsPath}`);
  const rest = (match[2] ?? '').replaceAll('\\', '/').replace(/\/+$/, '');
  return `/mnt/${(match[1] ?? '').toLowerCase()}${rest === '' ? '' : `/${rest}`}`;
}

/** Sensitive files and folders inside the workspace, to be hidden in the isolation. */
async function sensitiveEntries(
  root: string,
  files: SensitivePathMatcher,
): Promise<{ path: string; dir: boolean }[]> {
  const found: { path: string; dir: boolean }[] = [];
  const queue = [''];
  let seen = 0;
  while (queue.length > 0 && seen < SCAN_MAX_ENTRIES) {
    const dir = queue.shift() as string;
    const items = await readdir(join(root, dir), { withFileTypes: true }).catch(() => []);
    for (const item of items) {
      seen++;
      const rel = dir === '' ? item.name : `${dir}/${item.name}`;
      const isDir = item.isDirectory();
      if (isDir && (item.name === 'node_modules' || item.name === '.git')) continue;
      if (files.match(rel)) {
        found.push({ path: rel, dir: isDir });
        continue;
      }
      if (isDir) queue.push(rel);
    }
  }
  return found;
}

interface ScriptInput {
  policy: ExecutionPolicy;
  /** Workspace path as the shell running bwrap sees it. */
  workspace: string;
  hidden: readonly { path: string; dir: boolean }[];
  gitExists: boolean;
  /** Files of this run, as the shell sees them. */
  runDir: string;
  /** Unlisted hosts are asked through files in this folder (shell path), with this nonce. */
  ask?: { dir: string; nonce: string };
}

/**
 * The bash script that starts the network bridge (allowlist only) and runs
 * the command file inside bubblewrap. The command itself is read from a file,
 * so no quoting crosses process boundaries.
 */
export function sandboxScript(input: ScriptInput): string {
  const { policy, workspace, runDir } = input;
  const ws = shQuote(workspace);
  const allowlist = policy.network.mode === 'allowlist';
  const args: string[] = [
    'bwrap',
    '--unshare-user --unshare-pid --unshare-ipc --unshare-uts --unshare-cgroup-try --unshare-net',
    '--die-with-parent --new-session --clearenv',
    '--setenv PATH /usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
    '--setenv LANG C.UTF-8 --setenv TERM dumb',
    '--ro-bind /usr /usr --ro-bind /etc /etc',
    '--symlink usr/bin /bin --symlink usr/lib /lib --symlink usr/lib64 /lib64 --symlink usr/sbin /sbin',
    '--ro-bind-try /opt /opt',
    '--proc /proc --dev /dev --tmpfs /tmp',
  ];
  if (policy.sandbox.showHome) {
    args.push('--ro-bind-try "$HOME" "$HOME" --setenv HOME "$HOME"');
  } else {
    args.push('--tmpfs /home --dir /home/sandbox --setenv HOME /home/sandbox');
  }
  const writable = policy.sandbox.writable.map((w) =>
    w
      .replaceAll('\\', '/')
      .replace(/^\.\/?/, '')
      .replace(/\/+$/, ''),
  );
  if (writable.includes('')) {
    args.push(`--bind ${ws} ${ws}`);
  } else {
    args.push(`--ro-bind ${ws} ${ws}`);
    for (const w of writable) {
      const path = shQuote(`${workspace}/${w}`);
      args.push(`--bind-try ${path} ${path}`);
    }
  }
  if (input.gitExists && !policy.sandbox.gitWritable) {
    const git = shQuote(`${workspace}/.git`);
    args.push(`--ro-bind ${git} ${git}`);
  }
  for (const entry of input.hidden) {
    const path = shQuote(`${workspace}/${entry.path}`);
    args.push(entry.dir ? `--tmpfs ${path}` : `--ro-bind /dev/null ${path}`);
  }
  if (allowlist) {
    args.push(
      `--dir /run/bb --ro-bind ${shQuote(`${runDir}/bridge.py`)} /run/bb/bridge.py --bind "$SOCKDIR" /run/bb/net`,
      '--setenv HTTP_PROXY http://127.0.0.1:3128 --setenv HTTPS_PROXY http://127.0.0.1:3128',
      '--setenv http_proxy http://127.0.0.1:3128 --setenv https_proxy http://127.0.0.1:3128',
      '--setenv NO_PROXY 127.0.0.1,localhost --setenv no_proxy 127.0.0.1,localhost',
    );
  }
  args.push(`--chdir ${ws}`);

  const ports = policy.network.hostPorts.join(' ');
  const inner = allowlist
    ? `python3 /run/bb/bridge.py inside /run/bb/net/s ${ports} >/dev/null 2>&1 & sleep 0.3; exec bash -lc "$1"`
    : 'exec bash -lc "$1"';
  const config = JSON.stringify({
    allow: policy.network.allow,
    hostPorts: policy.network.hostPorts,
    ...(input.ask ? { askDir: input.ask.dir, nonce: input.ask.nonce } : {}),
  });
  return [
    '#!/bin/bash',
    'set -u',
    `CMD=$(cat ${shQuote(`${runDir}/command.sh`)})`,
    'command -v bwrap >/dev/null || { echo "bubblewrap(bwrap)이 설치되어 있지 않습니다" >&2; exit 127; }',
    ...(allowlist
      ? [
          'command -v python3 >/dev/null || { echo "허용 목록 네트워크에는 python3가 필요합니다" >&2; exit 127; }',
          'SOCKDIR=$(mktemp -d /tmp/bb-net.XXXXXX)',
          `python3 ${shQuote(`${runDir}/bridge.py`)} outside "$SOCKDIR/s" ${shQuote(config)} >/dev/null 2>&1 &`,
          'BRIDGE=$!',
          'for _ in $(seq 50); do [ -S "$SOCKDIR/s" ] && break; sleep 0.05; done',
        ]
      : []),
    `${args.join(' \\\n  ')} \\\n  -- bash -c ${shQuote(inner)} bb "$CMD"`,
    'CODE=$?',
    ...(allowlist ? ['kill "$BRIDGE" 2>/dev/null', 'rm -rf "$SOCKDIR"'] : []),
    'exit $CODE',
    '',
  ].join('\n');
}

interface Spawned {
  file: string;
  args: string[];
  verbatim?: boolean;
  decode?: (bytes: Buffer) => string;
}

function runProcess(spawned: Spawned, request: Omit<ExecRequest, 'command'>): Promise<ExecResult> {
  const started = Date.now();
  const output = new OutputBuffer();
  return new Promise((resolve) => {
    const child = spawn(spawned.file, spawned.args, {
      cwd: request.cwd,
      windowsHide: true,
      windowsVerbatimArguments: spawned.verbatim === true,
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let timedOut = false;
    let cancelled = false;
    const kill = (): void => {
      if (child.pid === undefined || child.exitCode !== null) return;
      if (process.platform === 'win32') {
        spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true });
      } else {
        try {
          process.kill(-child.pid, 'SIGKILL');
        } catch {
          child.kill('SIGKILL');
        }
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, request.timeoutMs);
    const onAbort = (): void => {
      cancelled = true;
      kill();
    };
    request.signal.addEventListener('abort', onAbort, { once: true });
    child.stdout.on('data', (c: Buffer) => output.push(c));
    child.stderr.on('data', (c: Buffer) => output.push(c));
    const finish = (exitCode: number | null): void => {
      clearTimeout(timer);
      request.signal.removeEventListener('abort', onAbort);
      const { output: text, truncated } = output.text(spawned.decode);
      resolve({
        exitCode,
        output: text,
        outputBytes: output.total,
        truncated,
        durationMs: Date.now() - started,
        timedOut,
        cancelled,
      });
    };
    child.on('error', (err) => {
      output.push(Buffer.from(`실행하지 못했습니다: ${err.message}\n`));
      finish(null);
    });
    child.on('close', (code) => finish(code));
  });
}

export interface RunnerOptions {
  files: SensitivePathMatcher;
  platform?: NodeJS.Platform;
}

function networkLabel(policy: ExecutionPolicy, isolated: boolean): string {
  if (!isolated) return '네트워크 제한 없음';
  if (policy.network.mode === 'deny-all') return '네트워크 차단';
  const hosts = policy.network.allow.length;
  const ports = policy.network.hostPorts.length;
  const asks = policy.network.unlisted === 'ask' ? ', 목록 밖은 물음' : '';
  // AppContainer shares this PC's ports, so its forwarder cannot take theirs (ADR 0021 §4.3).
  if (policy.isolation === 'appcontainer') {
    return `네트워크: 허용 목록(호스트 ${hosts}곳${asks}${ports > 0 ? ', 이 PC 포트 전달은 AppContainer 미지원' : ''})`;
  }
  return `네트워크: 허용 목록(호스트 ${hosts}곳${ports > 0 ? `, 이 PC 포트 ${ports}개` : ''}${asks})`;
}

/** Runner for the isolation chosen by the policy, or null when execution is off. */
export function createExecRunner(
  policy: ExecutionPolicy,
  options: RunnerOptions,
): ExecRunner | null {
  const isolation = policy.isolation;
  if (policy.shell !== 'enabled' || isolation === null) return null;
  const platform = options.platform ?? process.platform;
  const level = ISOLATION_LEVEL[isolation];
  const label = `${ISOLATION_LABEL[isolation]} · ${networkLabel(policy, level === 'L2')}`;

  if (isolation === 'none') {
    return {
      isolation,
      level,
      label,
      probe: () => Promise.resolve({ ok: true, detail: '격리 없이 이 PC에서 그대로 실행' }),
      run: (request) =>
        platform === 'win32'
          ? runProcess(
              {
                file: 'cmd.exe',
                // /s keeps the command exactly as typed.
                args: ['/d', '/s', '/c', `"${request.command}"`],
                verbatim: true,
                decode: decodeWindowsOutput,
              },
              request,
            )
          : runProcess({ file: '/bin/bash', args: ['-lc', request.command] }, request),
    };
  }

  if (isolation === 'appcontainer') return appContainerRunner(policy, options, label);

  const wsl = isolation === 'wsl';
  const shellPath = (path: string): string => (wsl ? toWslPath(path) : path);
  const runIsolated = async (request: ExecRequest): Promise<ExecResult> => {
    const runDir = join(tmpdir(), `blackbear-exec-${randomBytes(6).toString('hex')}`);
    await mkdir(runDir, { recursive: true });
    // Unlisted hosts are asked only with the allowlist bridge, an "ask" policy and someone to ask.
    const asking =
      policy.network.mode === 'allowlist' &&
      policy.network.unlisted === 'ask' &&
      request.askHost !== undefined;
    const askDir = join(runDir, 'ask');
    const nonce = randomBytes(16).toString('hex');
    let answers: HostAnswerer | undefined;
    try {
      const hidden = await sensitiveEntries(request.cwd, options.files);
      const gitExists = await readdir(join(request.cwd, '.git')).then(
        () => true,
        () => false,
      );
      if (asking && request.askHost) {
        await mkdir(askDir, { recursive: true });
        answers = new HostAnswerer(askDir, nonce, request.askHost);
      }
      const script = sandboxScript({
        policy,
        workspace: shellPath(request.cwd),
        hidden,
        gitExists,
        runDir: shellPath(runDir),
        ...(answers ? { ask: { dir: shellPath(askDir), nonce } } : {}),
      });
      await writeFile(join(runDir, 'run.sh'), script, { mode: 0o700 });
      await writeFile(join(runDir, 'command.sh'), request.command, { mode: 0o600 });
      if (policy.network.mode === 'allowlist') {
        await writeFile(join(runDir, 'bridge.py'), BRIDGE_PY, { mode: 0o600 });
      }
      const scriptPath = shellPath(join(runDir, 'run.sh'));
      return await runProcess(
        wsl
          ? {
              file: 'wsl.exe',
              args: [
                ...(policy.wslDistro ? ['-d', policy.wslDistro] : []),
                '--exec',
                'bash',
                scriptPath,
              ],
            }
          : { file: '/bin/bash', args: [scriptPath] },
        request,
      );
    } finally {
      await answers?.stop();
      await rm(runDir, { recursive: true, force: true });
    }
  };

  let probed: Promise<ProbeResult> | undefined;
  return {
    isolation,
    level,
    label,
    probe: () => {
      // The isolation must run and must cut the command off from the outside network.
      probed ??= runIsolated({
        command:
          'if timeout 3 bash -c "echo > /dev/tcp/1.1.1.1/443" 2>/dev/null; then echo LEAK; else echo ISOLATED; fi',
        cwd: tmpdir(),
        timeoutMs: PROBE_TIMEOUT_MS,
        signal: new AbortController().signal,
      }).then((r): ProbeResult => {
        if (r.exitCode === 0 && r.output.includes('ISOLATED')) {
          return { ok: true, detail: `${ISOLATION_LABEL[isolation]} 동작 확인(바깥 연결 차단)` };
        }
        if (r.output.includes('LEAK')) {
          return { ok: false, reason: '격리 안에서 바깥 연결이 차단되지 않았습니다' };
        }
        const why = r.output.trim().split('\n').at(-1) ?? '';
        return { ok: false, reason: why || `격리 실행 실패(종료 코드 ${r.exitCode ?? '없음'})` };
      });
      return probed;
    },
    run: runIsolated,
  };
}

const HOST_NAME = /^[a-z0-9.:-]{1,253}$/;
const ASK_POLL_MS = 100;

/**
 * Answers the bridge's questions about unlisted hosts (see bridge.ts): reads
 * "q-<n>.json" from the run's ask folder, asks one at a time, and writes
 * "a-<n>" atomically. A question without the run's nonce, or with a host or
 * port that does not look like one, is answered "deny" without asking.
 */
export class HostAnswerer {
  private readonly seen = new Set<string>();
  private readonly timer: ReturnType<typeof setInterval>;
  private queue: Promise<void> = Promise.resolve();
  private scanning = false;
  /** Ends questions still open when the command finishes or is cancelled. */
  private readonly closed = new AbortController();

  constructor(
    private readonly dir: string,
    private readonly nonce: string,
    private readonly ask: (host: string, port: number, signal: AbortSignal) => Promise<boolean>,
  ) {
    this.timer = setInterval(() => void this.scan(), ASK_POLL_MS);
  }

  private async scan(): Promise<void> {
    if (this.scanning) return;
    this.scanning = true;
    try {
      const names = await readdir(this.dir).catch(() => [] as string[]);
      for (const name of names) {
        const match = /^q-(\d{1,9})\.json$/.exec(name);
        if (!match || this.seen.has(name)) continue;
        this.seen.add(name);
        const id = match[1] ?? '';
        this.queue = this.queue.then(() => this.answer(join(this.dir, name), id));
      }
    } finally {
      this.scanning = false;
    }
  }

  private async answer(questionPath: string, id: string): Promise<void> {
    let approved = false;
    try {
      const raw = JSON.parse(await readFile(questionPath, 'utf8')) as Record<string, unknown>;
      const { host, port } = raw;
      if (
        raw['nonce'] === this.nonce &&
        typeof host === 'string' &&
        HOST_NAME.test(host) &&
        typeof port === 'number' &&
        Number.isInteger(port) &&
        port >= 1 &&
        port <= 65535
      ) {
        approved = this.closed.signal.aborted
          ? false
          : await this.ask(host, port, this.closed.signal);
      }
    } catch {
      approved = false;
    }
    const target = join(this.dir, `a-${id}`);
    await writeFile(`${target}.tmp`, `${this.nonce} ${approved ? 'allow' : 'deny'}`)
      .then(() => rename(`${target}.tmp`, target))
      .catch(() => undefined);
  }

  /** Stops watching and closes open questions (answered "deny"). */
  async stop(): Promise<void> {
    clearInterval(this.timer);
    this.closed.abort();
    await this.queue.catch(() => undefined);
  }
}

/** Container name per workspace, so one project's commands never reach another's folder. */
export function appContainerName(workspace: string): string {
  const hash = createHash('sha256').update(workspace.toLowerCase()).digest('hex').slice(0, 16);
  return `Blackbear.${hash}`;
}

function appContainerRunner(
  policy: ExecutionPolicy,
  options: RunnerOptions,
  label: string,
): ExecRunner {
  const sourceHash = createHash('sha256').update(APPCONTAINER_CS).digest('hex').slice(0, 12);
  const dll = join(tmpdir(), `blackbear-ac-${sourceHash}.dll`);
  const forwarderHash = createHash('sha256')
    .update(APPCONTAINER_FORWARDER_CS)
    .digest('hex')
    .slice(0, 12);
  const forwarder = join(tmpdir(), `blackbear-acfwd-${forwarderHash}.exe`);
  // With an allowlist the command reaches listed hosts through the proxy (ADR 0021 §4.3).
  const networked = policy.network.mode === 'allowlist';
  const run = async (request: ExecRequest): Promise<ExecResult> => {
    const runDir = join(tmpdir(), `blackbear-exec-${randomBytes(6).toString('hex')}`);
    await mkdir(runDir, { recursive: true });
    let answers: HostAnswerer | undefined;
    try {
      const network: string[] = [];
      if (networked) {
        network.push(`pipe blackbear-net-${randomBytes(12).toString('hex')}`);
        for (const rule of policy.network.allow) {
          network.push(`allow ${rule.host.toLowerCase()} ${rule.ports.join(',')}`);
        }
        if (policy.network.unlisted === 'ask' && request.askHost) {
          const askDir = join(runDir, 'ask');
          const nonce = randomBytes(16).toString('hex');
          await mkdir(askDir, { recursive: true });
          answers = new HostAnswerer(askDir, nonce, request.askHost);
          network.push(`ask ${askDir}`, `nonce ${nonce}`);
        }
        await writeFile(join(runDir, 'net.txt'), `${network.join('\n')}\n`);
        await writeFile(join(runDir, 'forwarder.cs'), APPCONTAINER_FORWARDER_CS);
      }
      const hidden = await sensitiveEntries(request.cwd, options.files);
      const writable = policy.sandbox.writable.map((w) =>
        w
          .replaceAll('/', '\\')
          .replace(/^\.\\?/, '')
          .replace(/\\+$/, ''),
      );
      const config = {
        writable,
        readable: policy.sandbox.readable,
        gitWritable: policy.sandbox.gitWritable,
        hidden: hidden.map((h) => ({ path: h.path.replaceAll('/', '\\'), dir: h.dir })),
      };
      await writeFile(join(runDir, 'ac.cs'), APPCONTAINER_CS);
      await writeFile(join(runDir, 'run.ps1'), APPCONTAINER_PS1);
      await writeFile(join(runDir, 'command.txt'), request.command);
      await writeFile(join(runDir, 'config.json'), JSON.stringify(config));
      return await runProcess(
        {
          file: 'powershell.exe',
          args: [
            '-NoProfile',
            '-NonInteractive',
            '-ExecutionPolicy',
            'Bypass',
            '-File',
            join(runDir, 'run.ps1'),
            join(runDir, 'ac.cs'),
            dll,
            appContainerName(request.cwd),
            request.cwd,
            join(runDir, 'command.txt'),
            join(runDir, 'config.json'),
            ...(networked
              ? [join(runDir, 'net.txt'), join(runDir, 'forwarder.cs'), forwarder]
              : []),
          ],
          decode: decodeWindowsOutput,
        },
        request,
      );
    } finally {
      await answers?.stop();
      await rm(runDir, { recursive: true, force: true });
    }
  };
  let probed: Promise<ProbeResult> | undefined;
  return {
    isolation: 'appcontainer',
    level: 'L2',
    label,
    probe: () => {
      probed ??= (async (): Promise<ProbeResult> => {
        const cwd = join(tmpdir(), 'blackbear-ac-probe');
        await mkdir(cwd, { recursive: true });
        const r = await run({
          command:
            "powershell -NoProfile -Command \"try { (New-Object Net.Sockets.TcpClient).Connect('1.1.1.1',443); 'LEAK' } catch { 'ISOLATED' }\"",
          cwd,
          timeoutMs: PROBE_TIMEOUT_MS,
          signal: new AbortController().signal,
        });
        if (r.output.includes('ISOLATED')) {
          return { ok: true, detail: 'AppContainer 격리 동작 확인(바깥 연결 차단)' };
        }
        if (r.output.includes('LEAK'))
          return { ok: false, reason: '격리 안에서 바깥 연결이 차단되지 않았습니다' };
        return {
          ok: false,
          reason: r.output.trim().split('\n').at(-1) || 'AppContainer 실행 실패',
        };
      })();
      return probed;
    },
    run,
  };
}
