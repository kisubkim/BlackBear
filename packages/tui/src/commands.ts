// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

/**
 * Slash command registry. Commands are data plus a handler; the TUI only
 * parses, completes and dispatches, so commands are testable without Ink.
 */

import type { TableRow } from './transcript.js';

export type OutputKind = 'info' | 'error' | 'user' | 'assistant' | 'tool';

export interface CommandIo {
  print(kind: OutputKind, text: string): void;
  /** Prints a titled table (label | value rows), e.g. /status. */
  table(title: string, rows: readonly TableRow[]): void;
  /** Prints a diff ("@@", " ", "-", "+" rows) under a title, coloured like file changes. */
  diff?(title: string, lines: readonly string[]): void;
  /**
   * Sends `prompt` to the model as a turn of the conversation, showing `shown`
   * as the user's line (e.g. "/init"); resolves when the turn ends.
   */
  ask(prompt: string, shown: string): Promise<void>;
  /**
   * Runs a long piece of work with `label` on the activity line; Esc aborts
   * the signal. Resolves with the work's result.
   */
  task<T>(label: string, work: (signal: AbortSignal) => Promise<T>): Promise<T>;
  exit(): void;
}

export interface SlashCommand<Ctx> {
  name: string;
  aliases?: readonly string[];
  /** Argument hint shown in help, e.g. "[모델 ID]". */
  args?: string;
  description: string;
  /** Choices for the argument, shown as a selectable list once "/name " is typed. */
  complete?(prefix: string, ctx: Ctx): ArgChoice[];
  /**
   * Enter on the bare command runs it (e.g. `/config` shows the overview)
   * instead of opening the choice list; the list still opens after "/name ".
   */
  runsBare?: boolean;
  /**
   * Runs at once while an answer is being written instead of waiting in the
   * queue (ADR 0043): views and settings. Model, mode and server changes made
   * then are held by the agent and applied when the answer ends. A function
   * decides per argument (e.g. `/skill` lists at once, a request waits).
   */
  whileBusy?: boolean | ((args: string) => boolean);
  run(args: string, ctx: Ctx, io: CommandIo): void | Promise<void>;
}

/** Whether `command` with `args` runs at once during an answer (ADR 0043). */
export function runsWhileBusy<Ctx>(command: SlashCommand<Ctx>, args: string): boolean {
  const rule = command.whileBusy;
  return typeof rule === 'function' ? rule(args.trim()) : rule === true;
}

export interface ArgChoice {
  /** Inserted as the argument. */
  value: string;
  label: string;
  description?: string;
  /** Optional second, dimmed line (e.g. a session's last question). */
  detail?: string;
  /**
   * A sub-command that needs more input (e.g. "/server remove"): Enter fills
   * it with a trailing space, which opens its own list, instead of running it.
   */
  next?: boolean;
}

export interface ParsedCommand {
  name: string;
  args: string;
}

/** `/name rest of line` → { name, args }; null for non-commands. A leading `//` escapes a slash. */
export function parseSlash(input: string): ParsedCommand | null {
  const text = input.trim();
  if (!text.startsWith('/') || text.startsWith('//')) return null;
  const match = /^\/(\S+)\s*([\s\S]*)$/.exec(text);
  if (!match) return null;
  return { name: (match[1] as string).toLowerCase(), args: (match[2] ?? '').trim() };
}

export class CommandRegistry<Ctx> {
  private readonly commands: SlashCommand<Ctx>[] = [];

  constructor(commands: readonly SlashCommand<Ctx>[] = []) {
    for (const c of commands) this.register(c);
  }

  register(command: SlashCommand<Ctx>): void {
    const names = [command.name, ...(command.aliases ?? [])];
    for (const n of names) {
      if (this.find(n)) throw new Error(`duplicate slash command: /${n}`);
    }
    this.commands.push(command);
  }

  list(): readonly SlashCommand<Ctx>[] {
    return this.commands;
  }

  find(name: string): SlashCommand<Ctx> | undefined {
    const n = name.toLowerCase();
    return this.commands.find((c) => c.name === n || c.aliases?.includes(n));
  }

  /** Command names (primary only) starting with `prefix` (without the slash). */
  complete(prefix: string): string[] {
    const p = prefix.toLowerCase();
    return this.commands.map((c) => c.name).filter((n) => n.startsWith(p));
  }

  /** Runs a parsed command; unknown commands are reported, never sent to the model. */
  async dispatch(parsed: ParsedCommand, ctx: Ctx, io: CommandIo): Promise<void> {
    const command = this.find(parsed.name);
    if (!command) {
      io.print('error', `알 수 없는 명령입니다: /${parsed.name} (/help 참고)`);
      return;
    }
    await command.run(parsed.args, ctx, io);
  }
}

/**
 * Tab completion for the editor text: completes a lone `/prefix` to the
 * unique matching command, or to the longest common prefix.
 */
export function completeSlash<Ctx>(registry: CommandRegistry<Ctx>, text: string): string | null {
  const match = /^\/(\S*)$/.exec(text);
  if (!match) return null;
  const candidates = registry.complete(match[1] ?? '');
  if (candidates.length === 0) return null;
  if (candidates.length === 1) return `/${candidates[0]} `;
  let common = candidates[0] as string;
  for (const c of candidates) {
    while (!c.startsWith(common)) common = common.slice(0, -1);
  }
  return common.length > (match[1] ?? '').length ? `/${common}` : null;
}
