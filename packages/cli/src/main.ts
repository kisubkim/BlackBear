// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { BlackbearError, ErrorCode, formatError, toBlackbearError } from '@blackbear/shared';
import { parseCli } from './args.js';
import { helpText } from './help.js';
import { ExitCode, cliVersion, exitCodeFor } from './io.js';
import type { Io } from './io.js';
import { loadRuntime } from './runtime.js';
import type { Runtime, RuntimeDeps } from './runtime.js';
import { ask } from './commands/ask.js';
import { doctor } from './commands/doctor.js';
import { modelList } from './commands/model-list.js';
import { configShow, policyShow } from './commands/show.js';

export interface MainDeps extends RuntimeDeps {
  /** Cancels long-running commands (wired to SIGINT by bin.ts). */
  signal?: AbortSignal;
  /** Injected to keep Ink out of unit tests that never start the TUI. */
  runInteractive?: (runtime: Runtime, deps: RuntimeDeps) => Promise<number>;
}

/** CLI entry point. Never throws: every failure becomes a message on stderr and an exit code. */
export async function main(argv: readonly string[], io: Io, deps: MainDeps = {}): Promise<number> {
  const parsed = parseCli(argv);
  if (!parsed.ok) {
    io.stderr.write(`${formatError(new BlackbearError(ErrorCode.CliUsage, parsed.message))}\n`);
    io.stderr.write('`blackbear --help`로 사용법을 확인하세요.\n');
    return ExitCode.Usage;
  }
  const { command, options } = parsed;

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
      default:
        break;
    }

    runtime = loadRuntime(options, io, deps);
    switch (command.name) {
      case 'config-show':
        return configShow(runtime, options.json);
      case 'policy-show':
        return policyShow(runtime, options.json);
      case 'model-list':
        return await modelList(runtime, options.json, deps);
      case 'ask':
        return await ask(
          runtime,
          command.prompt,
          deps.signal ?? new AbortController().signal,
          deps,
        );
      case 'interactive': {
        const run = deps.runInteractive ?? (await import('./interactive.js')).runInteractive;
        return await run(runtime, deps);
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
