// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { padToWidth, textWidth, truncateToWidth } from './width.js';

/**
 * Start-up banner: a black bear drawn in plain ASCII (box-drawing and block
 * characters are ambiguous-width in CJK locales and could break the layout),
 * with a short text column beside it. Every row is cut to the terminal width
 * so the banner never wraps.
 */

export const BEAR_ART: readonly string[] = [
  '    __           __',
  '   /  \\.-"""""-./  \\',
  '   \\    _     _    /',
  '    |  (o)   (o)  |',
  '    |     ___     |',
  '     \\   (_Y_)   /',
  "      '-._____.-'",
];

export interface BannerInfo {
  name: string;
  version: string;
  tagline: string;
  /** e.g. "gemma4:12b · 127.0.0.1:11434" */
  target: string;
  hint: string;
}

export type BannerTone = 'title' | 'normal' | 'dim';

export interface BannerRow {
  art: string;
  text: string;
  tone: BannerTone;
}

const ART_WIDTH = Math.max(...BEAR_ART.map(textWidth));
const GAP = 3;
/** Below this width the art is dropped and only the text is shown. */
export const BANNER_ART_MIN_COLUMNS = 56;

export function bannerRows(info: BannerInfo, columns: number): BannerRow[] {
  const texts: { text: string; tone: BannerTone }[] = [
    { text: '', tone: 'dim' },
    { text: `${info.name} v${info.version}`, tone: 'title' },
    { text: info.tagline, tone: 'dim' },
    { text: '', tone: 'dim' },
    { text: info.target, tone: 'normal' },
    { text: info.hint, tone: 'dim' },
    { text: '', tone: 'dim' },
  ];
  const max = Math.max(1, columns - 1);
  if (columns < BANNER_ART_MIN_COLUMNS) {
    return texts
      .filter((t) => t.text !== '')
      .map((t) => ({ art: '', text: truncateToWidth(t.text, max), tone: t.tone }));
  }
  const textMax = Math.max(1, max - ART_WIDTH - GAP);
  return BEAR_ART.map((art, i) => {
    const t = texts[i] ?? { text: '', tone: 'dim' as const };
    return {
      art: padToWidth(art, ART_WIDTH + GAP),
      text: truncateToWidth(t.text, textMax),
      tone: t.tone,
    };
  });
}
