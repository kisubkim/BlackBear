// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { renderMermaidASCII } from 'beautiful-mermaid';
import { textWidth } from './width.js';

/**
 * Mermaid in answers drawn as text (box-drawing characters), with
 * beautiful-mermaid (MIT; its layout uses elkjs, EPL-2.0, reviewed in
 * license-policy.json). /diagram opens the exact picture in a browser.
 *
 * The renderer counts every character as one column, so Hangul and other wide
 * characters would push box edges out of line. Each wide character is
 * therefore drawn as two one-column placeholders (private-use characters) and
 * put back afterwards: the boxes are sized for two columns, as on screen.
 */

const PRIVATE_USE_START = 0xe000;
const PRIVATE_USE_PAIRS = 3_000;

function maskWide(source: string): { masked: string; unmask: (text: string) => string } {
  const codes = new Map<string, number>();
  const chars: string[] = [];
  let masked = '';
  for (const ch of source) {
    if (textWidth(ch) < 2) {
      masked += ch;
      continue;
    }
    let index = codes.get(ch);
    if (index === undefined) {
      if (chars.length >= PRIVATE_USE_PAIRS) {
        masked += ch;
        continue;
      }
      index = chars.length;
      codes.set(ch, index);
      chars.push(ch);
    }
    masked += String.fromCharCode(PRIVATE_USE_START + index * 2, PRIVATE_USE_START + index * 2 + 1);
  }
  const unmask = (text: string): string => {
    let out = '';
    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i);
      const offset = code - PRIVATE_USE_START;
      if (offset >= 0 && offset < chars.length * 2) {
        // The first of a pair becomes the character; the second is dropped.
        if (offset % 2 === 0) out += chars[offset / 2] ?? '';
        continue;
      }
      out += text[i] ?? '';
    }
    return out;
  };
  return { masked, unmask };
}

/**
 * The diagram as text lines, or null when it cannot be drawn (an unsupported
 * kind, a syntax error, an unfinished block while streaming) or is wider than
 * `maxWidth`: the source is shown instead.
 */
export function mermaidToText(source: string, maxWidth: number): string[] | null {
  if (source.trim() === '') return null;
  const { masked, unmask } = maskWide(source);
  let drawn: string;
  try {
    drawn = renderMermaidASCII(masked, {
      colorMode: 'none',
      paddingX: 3,
      paddingY: 2,
    });
  } catch {
    return null;
  }
  const lines = unmask(drawn)
    .split('\n')
    .map((l) => l.replace(/\s+$/, ''));
  while (lines.length > 0 && lines[0] === '') lines.shift();
  while (lines.length > 0 && lines.at(-1) === '') lines.pop();
  if (lines.length === 0) return null;
  if (lines.some((l) => textWidth(l) > maxWidth)) return null;
  return lines;
}
