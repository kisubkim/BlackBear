// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { textWidth } from '@blackbear/tui';

/**
 * Turns a terminal frame (text with ANSI SGR colors) into an SVG picture of a
 * terminal window, for the user guide's screenshots (docs/images). Cells are
 * laid on a fixed grid; Hangul and other wide characters take two cells.
 */

const ESC = String.fromCharCode(27);
const CELL_W = 9;
const CELL_H = 19;
const PAD = 14;
const TITLE_H = 30;
const FG = '#cccccc';
const BG = '#1e1e1e';

/** Dark terminal palette (normal 30-37, bright 90-97). */
const PALETTE = [
  '#1e1e1e',
  '#f14c4c',
  '#23d18b',
  '#e5c07b',
  '#3b8eea',
  '#d670d6',
  '#29b8db',
  '#e5e5e5',
  '#808080',
  '#ff6b6b',
  '#4ee6a0',
  '#f5f543',
  '#61afef',
  '#e58fe5',
  '#5fd7ff',
  '#ffffff',
];

interface Style {
  fg: string | null;
  bg: string | null;
  bold: boolean;
  dim: boolean;
  inverse: boolean;
}

const plainStyle = (): Style => ({ fg: null, bg: null, bold: false, dim: false, inverse: false });

function applySgr(style: Style, codes: number[]): Style {
  const s = { ...style };
  for (let i = 0; i < codes.length; i++) {
    const c = codes[i] ?? 0;
    if (c === 0) Object.assign(s, plainStyle());
    else if (c === 1) s.bold = true;
    else if (c === 2) s.dim = true;
    else if (c === 22) {
      s.bold = false;
      s.dim = false;
    } else if (c === 7) s.inverse = true;
    else if (c === 27) s.inverse = false;
    else if (c >= 30 && c <= 37) s.fg = PALETTE[c - 30] ?? null;
    else if (c >= 90 && c <= 97) s.fg = PALETTE[c - 90 + 8] ?? null;
    else if (c === 39) s.fg = null;
    else if (c >= 40 && c <= 47) s.bg = PALETTE[c - 40] ?? null;
    else if (c >= 100 && c <= 107) s.bg = PALETTE[c - 100 + 8] ?? null;
    else if (c === 49) s.bg = null;
    else if ((c === 38 || c === 48) && codes[i + 1] === 2) {
      const hex = `#${codes
        .slice(i + 2, i + 5)
        .map((n) => n.toString(16).padStart(2, '0'))
        .join('')}`;
      if (c === 38) s.fg = hex;
      else s.bg = hex;
      i += 4;
    } else if ((c === 38 || c === 48) && codes[i + 1] === 5) i += 2;
  }
  return s;
}

const escapeXml = (t: string): string =>
  t.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

interface Run {
  text: string;
  col: number;
  cells: number;
  style: Style;
}

/** Splits a line into runs of one style and one character width (1 or 2 cells). */
function runs(line: string, start: Style): { runs: Run[]; end: Style } {
  const out: Run[] = [];
  let style = start;
  let col = 0;
  const sgr = new RegExp(`^${ESC}\\[([0-9;]*)m`);
  let i = 0;
  while (i < line.length) {
    const rest = line.slice(i);
    const m = sgr.exec(rest);
    if (m) {
      style = applySgr(style, (m[1] === '' ? '0' : (m[1] ?? '0')).split(';').map(Number));
      i += m[0].length;
      continue;
    }
    if (rest.startsWith(ESC)) {
      // Other escape sequences (cursor moves) are not drawn.
      // eslint-disable-next-line no-control-regex -- other escape sequences
      const other = /^\x1b\[[0-9;?]*[A-Za-z]/.exec(rest);
      i += other ? other[0].length : 1;
      continue;
    }
    const ch = String.fromCodePoint(rest.codePointAt(0) ?? 32);
    i += ch.length;
    const w = Math.max(1, textWidth(ch));
    const last = out.at(-1);
    if (last && last.style === style && last.cells / Array.from(last.text).length === w) {
      last.text += ch;
      last.cells += w;
    } else out.push({ text: ch, col, cells: w, style });
    col += w;
  }
  return { runs: out, end: style };
}

export function frameToSvg(frame: string, columns: number, title = 'Blackbear'): string {
  const lines = frame.split('\n');
  const width = PAD * 2 + columns * CELL_W;
  const height = TITLE_H + PAD * 2 + lines.length * CELL_H;
  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
    `<rect width="${width}" height="${height}" rx="8" fill="${BG}"/>`,
    `<rect width="${width}" height="${TITLE_H}" rx="8" fill="#2d2d2d"/>`,
    `<rect y="${TITLE_H - 8}" width="${width}" height="8" fill="#2d2d2d"/>`,
    ...['#ff5f57', '#febc2e', '#28c840'].map(
      (c, k) => `<circle cx="${18 + k * 20}" cy="${TITLE_H / 2}" r="6" fill="${c}"/>`,
    ),
    `<text x="${width / 2}" y="${TITLE_H / 2 + 5}" fill="#9d9d9d" font-family="Segoe UI, sans-serif" font-size="13" text-anchor="middle">${escapeXml(title)}</text>`,
    `<g font-family="Consolas, 'Cascadia Mono', 'Malgun Gothic', monospace" font-size="15">`,
  ];
  let style = plainStyle();
  lines.forEach((line, row) => {
    const { runs: rs, end } = runs(line, style);
    style = end;
    const y = TITLE_H + PAD + row * CELL_H;
    for (const r of rs) {
      let fg = r.style.fg ?? FG;
      let bg = r.style.bg;
      if (r.style.inverse) {
        [fg, bg] = [bg ?? BG, fg];
      }
      const x = PAD + r.col * CELL_W;
      const w = r.cells * CELL_W;
      if (bg) parts.push(`<rect x="${x}" y="${y}" width="${w}" height="${CELL_H}" fill="${bg}"/>`);
      if (r.text.trim() === '') continue;
      // Every character is centred in its own cell(s), so mixed fonts keep the grid.
      const attrs = [
        `fill="${fg}"`,
        r.style.bold ? 'font-weight="bold"' : '',
        r.style.dim ? 'opacity="0.55"' : '',
      ].filter(Boolean);
      const chars = Array.from(r.text);
      const cw = (r.cells / chars.length) * CELL_W;
      parts.push(`<g ${attrs.join(' ')}>`);
      chars.forEach((ch, k) => {
        if (ch === ' ') return;
        parts.push(
          `<text x="${x + k * cw + cw / 2}" y="${y + CELL_H - 5}" text-anchor="middle">${escapeXml(ch)}</text>`,
        );
      });
      parts.push('</g>');
    }
  });
  parts.push('</g>', '</svg>');
  return parts.join('\n');
}
