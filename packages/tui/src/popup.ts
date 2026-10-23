// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import type { CommandRegistry } from './commands.js';

export interface PopupItem {
  name: string;
  args: string | undefined;
  description: string;
}

export interface SlashPopup {
  items: PopupItem[];
  /** Index into `items`, clamped. */
  selected: number;
  /** Items currently visible (a window around the selection). */
  visible: PopupItem[];
  /** Index of the first visible item. */
  offset: number;
}

export const POPUP_MAX_VISIBLE = 8;

/**
 * Popup for an editor holding just `/prefix`: commands whose name starts with
 * the prefix. Returns null when the popup should not be shown.
 */
export function slashPopup<Ctx>(
  registry: CommandRegistry<Ctx>,
  text: string,
  selected: number,
  maxVisible = POPUP_MAX_VISIBLE,
): SlashPopup | null {
  const match = /^\/(\S*)$/.exec(text);
  if (!match) return null;
  const prefix = (match[1] ?? '').toLowerCase();
  const items = registry
    .list()
    .filter((c) => c.name.startsWith(prefix))
    .map((c) => ({ name: c.name, args: c.args, description: c.description }));
  if (items.length === 0) return null;
  const sel = Math.min(Math.max(0, selected), items.length - 1);
  const size = Math.min(maxVisible, items.length);
  const offset = Math.min(Math.max(0, sel - size + 1), items.length - size);
  return { items, selected: sel, visible: items.slice(offset, offset + size), offset };
}

/** Selection after an up/down key, wrapping around. */
export function moveSelection(popup: SlashPopup, delta: -1 | 1): number {
  const n = popup.items.length;
  return (popup.selected + delta + n) % n;
}
