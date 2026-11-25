// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { BlackbearError, ErrorCode, formatError, toBlackbearError } from '@blackbear/shared';
import { parseCli } from './args.js';
import { helpText } from './help.js';
import { ExitCode, cliVersion, exitCodeFor } from './io.js';
import type { Io } from '@blackbear/engine';
import { loadRuntime } from '@blackbear/engine';
import type { Runtime, RuntimeDeps } from '@blackbear/engine';
import { ask } from './commands/ask.js';
import { serveStdio } from './commands/serve.js';
import { doctor } from './commands/doctor.js';
import { policyKeygen, policySign } from './commands/policy-sign.js';
import { auditVerify } from './commands/audit.js';
import { releaseSign, updateCheck, updateInstall } from './commands/update.js';
import type { UpdateDeps } from './commands/update.js';
import { recordAudit } from '@blackbear/policy';
import { refreshRemotePolicy, remoteResultText } from '@blackbear/engine';
import { modelList } from './commands/model-list.js';
import { configCheck, configShow, policyCheck, policyPrompt, policyShow } from './commands/show.js';
import { sessionsDelete, sessionsList } from './commands/sessions.js';
import { backupListText, createBackup, personalMode, restoreBackup } from './maintenance.js';
import { mcpHash } from './commands/mcp.js';
import { skillCommand } from './commands/skill.js';
import { serverAdd, serverList, serverRemove, serverUse } from './commands/server.js';
import type { SessionOptions } from '@blackbear/engine';

export interface MainDeps extends RuntimeDeps, UpdateDeps {
  /** Cancels long-running commands (wired to SIGINT by bin.ts). */
  signal?: AbortSignal;
  /** Injected to keep Ink out of unit tests that never start the TUI. */
  runInteractive?: (
    runtime: Runtime,
    deps: RuntimeDeps,
    sessionOptions: SessionOptions,
  ) => Promise<number>;
  /** Test hook: protocol lines for `serve --stdio` instead of the real stdin. */
  serveInput?: AsyncIterable<string>;
}

/** CLI entry point. Never throws: every failure becomes a message on stderr and an exit code. */
/** Runs a personal-mode or backup step and prints its result or why it failed. */
function maintenance(runtime: Runtime, step: (rt: Runtime) => string): number {
  try {
    runtime.io.stdout.write(`${step(runtime)}
`);
    return ExitCode.Ok;
  } catch (error) {
    runtime.io.stderr.write(`${error instanceof Error ? error.message : String(error)}
`);
    return ExitCode.Failure;
  }
}

export async function main(argv: readonly string[], io: Io, deps: MainDeps = {}): Promise<number> {
  const parsed = parseCli(argv);
  if (!parsed.ok) {
    io.stderr.write(`${formatError(new BlackbearError(ErrorCode.CliUsage, parsed.message))}\n`);
    io.stderr.write('`blackbear --help`로 사용법을 확인하세요.\n');
    return ExitCode.Usage;
  }
  const { command, options } = parsed;
  const sessionOptions: SessionOptions = {
    resume: options.resume,
    continueLatest: options.continueLatest,
    ephemeral: options.ephemeral,
  };

  let runtime: Runtime | undefined;
  try {
    switch (command.name) {
      case 'version':
        io.stdout.write(`${cliVersion()}\n`);
        return ExitCode.Ok;
      case 'help':
        io.stdout.write(`${helpText(command.topic)}\n`);
        return ExitCode.Ok;
      case 'doctor':
        return await doctor(options, io, deps);
      case 'policy-keygen':
        return policyKeygen(io, command.folder, command.kid);
      case 'mcp-hash':
        return mcpHash(io, command.files);
      case 'policy-sign':
        return policySign(io, command.args);
      case 'release-sign':
        return releaseSign(io, command.args);
      default:
        break;
    }

    // The policy server first (ADR 0016), so this run already uses what it says.
    const remote = await refreshRemotePolicy(io, deps, command.name === 'policy-pull');
    runtime = loadRuntime(options, io, { version: cliVersion(), ...deps });
    if (remote) {
      recordAudit(runtime.logger, {
        type: 'policy.remote_fetched',
        ok: remote.ok,
        ...(remote.ok ? { policyVersion: remote.policyVersion } : { reason: remote.reason }),
      });
    }
    switch (command.name) {
      case 'config-show':
        return configShow(runtime, options.json);
      case 'config-check':
        return configCheck(runtime, command.file);
      case 'policy-show':
        return policyShow(runtime, options.json);
      case 'policy-pull':
        io.stdout.write(`${remoteResultText(remote ?? { ok: false, reason: 'not_configured' })}\n`);
        return remote?.ok ? policyShow(runtime, false) : ExitCode.Failure;
      case 'audit-verify':
        return auditVerify(runtime, options.json);
      case 'update':
        return command.checkOnly
          ? await updateCheck(runtime, deps)
          : await updateInstall(runtime, deps);
      case 'policy-check':
        return policyCheck(runtime, command.file, options.json);
      case 'policy-prompt':
        return policyPrompt(runtime, command.file, options.json);
      case 'skill':
        return await skillCommand(runtime, command.action, command.arg, options.yes, deps.fetch);
      case 'personal':
        return maintenance(runtime, (rt) => personalMode(rt, command.action));
      case 'backup':
        return maintenance(runtime, (rt) => createBackup(rt, command.file));
      case 'backup-list':
        return maintenance(runtime, (rt) => backupListText(rt));
      case 'restore':
        return maintenance(runtime, (rt) => restoreBackup(rt, command.which));
      case 'model-list':
        return await modelList(runtime, options.json, deps);
      case 'sessions-list':
        return await sessionsList(runtime, options.all, options.json);
      case 'sessions-delete':
        return await sessionsDelete(runtime, command.id);
      case 'server-list':
        return serverList(runtime, options.json);
      case 'server-add':
        return await serverAdd(
          runtime,
          command.url,
          command.options,
          deps.signal ?? new AbortController().signal,
          deps,
        );
      case 'server-use':
        return await serverUse(
          runtime,
          command.serverName,
          deps.signal ?? new AbortController().signal,
          deps,
        );
      case 'server-remove':
        return serverRemove(runtime, command.serverName);
      case 'ask':
        return await ask(
          runtime,
          command.prompt,
          deps.signal ?? new AbortController().signal,
          deps,
          sessionOptions,
        );
      case 'serve':
        return await serveStdio(
          runtime,
          deps,
          sessionOptions,
          deps.signal ?? new AbortController().signal,
          deps.serveInput,
        );
      case 'interactive': {
        const run = deps.runInteractive ?? (await import('./interactive.js')).runInteractive;
        return await run(runtime, deps, sessionOptions);
      }
    }
  } catch (err) {
    const error = toBlackbearError(err);
    runtime?.logger.error('cli.command_failed', {
      code: error.code,
      data: { command: command.name },
    });
    io.stderr.write(`${formatError(error)}\n`);
    return exitCodeFor(error);
  }
}
