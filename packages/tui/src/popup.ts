// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import type { CommandRegistry } from './commands.js';

/**
 * Selectable list shown above the editor:
 * - `/prefix`        → matching commands;
 * - `/name argprefix` → the command's argument choices (sessions, models, modes).
 */
export interface PopupItem {
  key: string;
  label: string;
  description: string;
  /** Optional second line under the item. */
  detail?: string;
  /** Editor text after Tab. */
  fill: string;
  /** Text submitted on Enter, or null when Enter should only fill (argument still required). */
  run: string | null;
}

export interface SlashPopup {
  kind: 'command' | 'argument';
  items: PopupItem[];
  /** Index into `items`, clamped. */
  selected: number;
  /** Items currently visible (a window around the selection). */
  visible: PopupItem[];
  /** Index of the first visible item. */
  offset: number;
}

export const POPUP_MAX_VISIBLE = 5;
export const POPUP_MAX_VISIBLE_DETAILED = 3;

/** Terminal rows the popup occupies (items plus their detail lines). */
export function popupRowCount(popup: SlashPopup | null): number {
  return popup ? popup.visible.reduce((n, i) => n + (i.detail ? 2 : 1), 0) : 0;
}

function commandItems<Ctx>(registry: CommandRegistry<Ctx>, prefix: string): PopupItem[] {
  return (
    registry
      .list()
      .filter((c) => c.name.startsWith(prefix))
      // A name typed in full comes first ("/mode" must not pick "/model").
      .sort((x, y) => Number(y.name === prefix) - Number(x.name === prefix))
      .map((c) => ({
        key: c.name,
        label: `/${c.name}${c.args ? ` ${c.args}` : ''}`,
        description: c.description,
        fill: `/${c.name} `,
        // Commands with a required argument (`<…>`) or a list of choices open that list
        // (via the fill text); the rest, and those that also run bare, run right away.
        run: c.args?.startsWith('<') || (c.complete && !c.runsBare) ? null : `/${c.name}`,
      }))
  );
}

function argumentItems<Ctx>(
  registry: CommandRegistry<Ctx>,
  name: string,
  prefix: string,
  ctx: Ctx,
): PopupItem[] {
  const command = registry.find(name);
  if (!command?.complete) return [];
  return command.complete(prefix, ctx).map((choice) => ({
    key: choice.value,
    label: choice.label,
    description: choice.description ?? '',
    ...(choice.detail ? { detail: choice.detail } : {}),
    fill: `/${command.name} ${choice.value}${choice.next ? ' ' : ''}`,
    run: choice.next ? null : `/${command.name} ${choice.value}`,
  }));
}

export function slashPopup<Ctx>(
  registry: CommandRegistry<Ctx>,
  text: string,
  selected: number,
  ctx: Ctx,
  maxVisible = POPUP_MAX_VISIBLE,
): SlashPopup | null {
  let kind: SlashPopup['kind'];
  let items: PopupItem[];
  const command = /^\/(\S*)$/.exec(text);
  // The argument may have several words ("/server remove v"); each command decides.
  const argument = /^\/(\S+) (.*)$/.exec(text);
  if (command) {
    kind = 'command';
    items = commandItems(registry, (command[1] ?? '').toLowerCase());
  } else if (argument) {
    kind = 'argument';
    items = argumentItems(registry, argument[1] ?? '', argument[2] ?? '', ctx);
  } else {
    return null;
  }
  if (items.length === 0) return null;
  const sel = Math.min(Math.max(0, selected), items.length - 1);
  // Two-line items take twice the room, so fewer are shown at once.
  const limit = items.some((i) => i.detail)
    ? Math.min(maxVisible, POPUP_MAX_VISIBLE_DETAILED)
    : maxVisible;
  const size = Math.min(limit, items.length);
  const offset = Math.min(Math.max(0, sel - size + 1), items.length - size);
  return { kind, items, selected: sel, visible: items.slice(offset, offset + size), offset };
}

/** Selection after an up/down key, wrapping around. */
export function moveSelection(popup: SlashPopup, delta: -1 | 1): number {
  const n = popup.items.length;
  return (popup.selected + delta + n) % n;
}
