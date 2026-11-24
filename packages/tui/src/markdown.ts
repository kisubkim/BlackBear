// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { Lexer } from 'marked';
import type { Token, Tokens } from 'marked';
import { wrapLikeInk } from './cursor.js';
import { textWidth, truncateToWidth } from './width.js';
import { mermaidToText } from './mermaid-text.js';

/**
 * Renders Markdown (model answers) as styled terminal rows: headings, bold,
 * code, lists, quotes and tables are shown with styles instead of their
 * markup characters. `marked` only parses; layout is done here so wrapping
 * and East Asian widths match the rest of the transcript.
 *
 * Incomplete markup while streaming ("**bol") is plain text until it is
 * closed, so partial answers never break the layout.
 */

const ESC = String.fromCharCode(27);
const sgr = (open: number, close: number) => (text: string) =>
  text === '' ? '' : `${ESC}[${open}m${text}${ESC}[${close}m`;

const bold = sgr(1, 22);
const dim = sgr(2, 22);
const italic = sgr(3, 23);
const underline = sgr(4, 24);
const strike = sgr(9, 29);
const cyan = sgr(36, 39);
const yellow = sgr(33, 39);
const blue = sgr(34, 39);

const ANSI = new RegExp(`${ESC}\\[[0-9;]*m`, 'g');
// Spaces at the end of a row, possibly followed by style resets.
const TRAILING_SPACES = new RegExp(`[ ]+((?:${ESC}\\[[0-9;]*m)*)$`);

/** Visible text of a styled string. */
export function stripAnsi(text: string): string {
  return text.replace(ANSI, '');
}

const ENTITIES: Record<string, string> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
};

function unescape(text: string): string {
  return text.replace(/&(?:amp|lt|gt|quot|#39);/g, (m) => ENTITIES[m] ?? m);
}

function inline(tokens: readonly Token[] | undefined, fallback = ''): string {
  if (!tokens) return unescape(fallback);
  return tokens.map(inlineToken).join('');
}

function inlineToken(token: Token): string {
  const t = token as Tokens.Generic;
  switch (token.type) {
    case 'strong':
      return bold(inline(t.tokens, t.text as string));
    case 'em':
      return italic(inline(t.tokens, t.text as string));
    case 'del':
      return strike(inline(t.tokens, t.text as string));
    case 'codespan':
      return yellow(unescape(t.text as string));
    case 'br':
      return '\n';
    case 'link': {
      const link = token as Tokens.Link;
      const label = inline(link.tokens, link.text);
      const href = link.href;
      const shown = stripAnsi(label);
      // Autolinks and links whose text is the address show the address once.
      return shown === href || link.autolink
        ? underline(blue(label))
        : `${underline(blue(label))}${dim(` (${href})`)}`;
    }
    case 'image':
      return dim(`[이미지: ${(token as Tokens.Image).text || (token as Tokens.Image).href}]`);
    case 'html':
      // Models put <br> in table cells and lists to break lines.
      if (/^<br\s*\/?>$/i.test((t.text as string).trim())) return '\n';
      return unescape(t.text as string);
    case 'escape':
      return unescape(t.text as string);
    case 'checkbox':
      return (token as Tokens.Checkbox).checked ? '[x] ' : '[ ] ';
    case 'text':
      return t.tokens ? inline(t.tokens) : boldLeftovers(unescape(t.text as string));
    default:
      return t.tokens ? inline(t.tokens) : unescape((t.text as string | undefined) ?? t.raw);
  }
}

// "**...**" pairs that are still plain text after parsing.
const LEFTOVER_BOLD = /\*\*(?=\S)([^*\n]+?)(?<=\S)\*\*/g;

/**
 * CommonMark does not close "**" that follows punctuation and is directly
 * followed by a letter, so Korean like "**'민중의 신앙'**에" or
 * "**천주교(Catholicism)**로" stays unformatted. Models write this often;
 * such leftover pairs inside one text run are made bold here.
 */
function boldLeftovers(text: string): string {
  return text.includes('**')
    ? text.replace(LEFTOVER_BOLD, (_m, inner: string) => bold(inner))
    : text;
}

/**
 * Wraps a styled block to `width` and adds a prefix: `first` on the first
 * row, `rest` on the others (both of the same display width). One space
 * moved to the start of a wrapped row is dropped so continuation rows align.
 */
function hang(text: string, width: number, first: string, rest: string): string[] {
  const inner = Math.max(1, width - textWidth(stripAnsi(first)));
  const rows = text.split('\n').flatMap((line) =>
    wrapLikeInk(line, inner)
      .split('\n')
      .map((row, i) => (i > 0 && stripAnsi(row).startsWith(' ') ? row.replace(' ', '') : row))
      .map((row) => row.replace(TRAILING_SPACES, '$1')),
  );
  return rows.map((row, i) => (i === 0 ? first : rest) + row);
}

function blocks(tokens: readonly Token[], width: number): string[] {
  const out: string[] = [];
  for (const token of tokens) {
    const rows = block(token, width);
    if (rows === null) {
      // Blank lines between blocks: at most one.
      if (out.length > 0 && out[out.length - 1] !== '') out.push('');
      continue;
    }
    out.push(...rows);
  }
  return out;
}

/** Rows of one block token, or null for vertical space. */
function block(token: Token, width: number): string[] | null {
  switch (token.type) {
    case 'space':
      return null;
    case 'heading': {
      const h = token as Tokens.Heading;
      const text = inline(h.tokens, h.text);
      const styled = h.depth <= 1 ? bold(underline(cyan(text))) : bold(cyan(text));
      return hang(styled, width, '', '');
    }
    case 'paragraph': {
      const p = token as Tokens.Paragraph;
      return hang(inline(p.tokens, p.text), width, '', '');
    }
    case 'text': {
      // Tight list items hold their inline content in a block-level text token.
      const t = token as Tokens.Text;
      return hang(inline(t.tokens, t.text), width, '', '');
    }
    case 'code':
      return codeBlock(token as Tokens.Code, width);
    case 'blockquote': {
      const inner = blocks((token as Tokens.Blockquote).tokens, Math.max(1, width - 2));
      return inner.map((row) => `${dim('│')} ${dim(row)}`);
    }
    case 'list':
      return list(token as Tokens.List, width, 0);
    case 'table':
      return table(token as Tokens.Table, width);
    case 'hr':
      return [dim('─'.repeat(Math.max(1, Math.min(width, 40))))];
    case 'html':
      return hang(dim((token as Tokens.HTML).text.trimEnd()), width, '', '');
    case 'def':
      return [];
    default: {
      const g = token as Tokens.Generic;
      return hang(unescape(((g.text as string | undefined) ?? g.raw).trimEnd()), width, '', '');
    }
  }
}

/**
 * A code row on a grey band the width of the answer. No bar or indent at the
 * left: a command selected on screen (or with the terminal's own selection)
 * copies as it is. The text color is set too, so a light theme stays readable.
 */
function codeRow(text: string, width: number): string {
  const pad = ' '.repeat(Math.max(0, width - textWidth(text)));
  return `${ESC}[48;5;236;38;5;252m${text}${pad}${ESC}[39;49m`;
}

function codeBlock(code: Tokens.Code, width: number): string[] {
  const rows: string[] = [];
  // Mermaid is drawn as a diagram when it can be; the exact picture is one /diagram away.
  if (code.lang?.trim().toLowerCase() === 'mermaid') {
    const drawn = mermaidToText(code.text, Math.max(1, width - 2));
    if (drawn) {
      return [
        ...drawn.map((line) => `  ${line}`),
        dim('  (Mermaid 그림 · /diagram 으로 브라우저에서 보기)'),
      ];
    }
    rows.push(
      dim('mermaid · 글자로 그릴 수 없어 원문을 보여 줍니다 · /diagram 으로 브라우저에서 보기'),
    );
  } else if (code.lang) rows.push(dim(code.lang));
  const inner = Math.max(1, width);
  for (const line of code.text.split('\n')) {
    // Code keeps its own spacing: wrapped rows are not re-aligned.
    for (const row of wrapLikeInk(line, inner).split('\n')) rows.push(codeRow(row, inner));
  }
  return rows;
}

const BULLETS = ['•', '◦', '▸'] as const;

function list(token: Tokens.List, width: number, depth: number): string[] {
  const start = typeof token.start === 'number' ? token.start : 1;
  const markers = token.items.map((_, i) =>
    token.ordered ? `${start + i}.` : (BULLETS[depth % BULLETS.length] ?? '•'),
  );
  const markerWidth = Math.max(...markers.map((m) => textWidth(m)));
  const out: string[] = [];
  token.items.forEach((item, i) => {
    const marker = `${(markers[i] ?? '').padEnd(markerWidth)} `;
    const indent = ' '.repeat(markerWidth + 1);
    const inner = Math.max(1, width - indent.length);
    const rows: string[] = [];
    for (const child of item.tokens) {
      if (child.type === 'list') {
        rows.push(...list(child as Tokens.List, inner, depth + 1));
        continue;
      }
      const childRows = block(child, inner);
      if (childRows === null) {
        if (item.loose && rows.length > 0) rows.push('');
        continue;
      }
      rows.push(...childRows);
    }
    const task = item.task ? (item.checked ? '[x] ' : '[ ] ') : '';
    rows.forEach((row, r) => {
      if (r === 0) out.push(`${marker}${task}${row}`);
      else out.push(row === '' ? '' : `${indent}${row}`);
    });
    if (rows.length === 0) out.push(marker.trimEnd());
  });
  return out;
}

/**
 * Columns sized to their content; when the table is wider than the screen
 * the widest columns are narrowed and their cells wrap onto more rows.
 */
function table(token: Tokens.Table, width: number): string[] {
  // Line breaks inside a cell (<br>) stay line breaks within the cell.
  const cells = [token.header, ...token.rows].map((row) =>
    row.map((cell) => inline(cell.tokens, cell.text)),
  );
  const columns = token.header.length;
  const widths = Array.from({ length: columns }, (_, c) =>
    Math.max(
      1,
      ...cells.flatMap((row) => (row[c] ?? '').split('\n').map((l) => textWidth(stripAnsi(l)))),
    ),
  );
  // Each column takes its width plus " │ " separators.
  const budget = Math.max(columns, width - (columns - 1) * 3);
  while (widths.reduce((a, b) => a + b, 0) > budget) {
    const widest = widths.indexOf(Math.max(...widths));
    if ((widths[widest] ?? 1) <= 3) break;
    widths[widest] = (widths[widest] ?? 1) - 1;
  }
  // A cell's rows at its column width; a space carried to a wrapped row's start is dropped.
  const wrapCell = (styled: string, c: number): string[] =>
    styled.split('\n').flatMap((part) =>
      wrapLikeInk(part, widths[c] ?? 1)
        .split('\n')
        .map((row, i) => (i > 0 && stripAnsi(row).startsWith(' ') ? row.replace(' ', '') : row))
        .map((row) => row.replace(TRAILING_SPACES, '$1')),
    );
  const fit = (styled: string, c: number): string => {
    const w = widths[c] ?? 1;
    const plain = stripAnsi(styled);
    const text = textWidth(plain) > w ? truncateToWidth(plain, w) : styled;
    const pad = Math.max(0, w - textWidth(stripAnsi(text)));
    const align = token.align[c];
    if (align === 'right') return ' '.repeat(pad) + text;
    if (align === 'center') {
      const left = Math.floor(pad / 2);
      return ' '.repeat(left) + text + ' '.repeat(pad - left);
    }
    return text + ' '.repeat(pad);
  };
  // One table row: as many screen rows as its tallest cell.
  const line = (row: string[], header: boolean): string[] => {
    const wrapped = Array.from({ length: columns }, (_, c) =>
      wrapCell(header ? bold(row[c] ?? '') : (row[c] ?? ''), c),
    );
    const height = Math.max(1, ...wrapped.map((w) => w.length));
    return Array.from({ length: height }, (_, r) =>
      wrapped
        .map((parts, c) => fit(parts[r] ?? '', c))
        .join(` ${dim('│')} `)
        .trimEnd(),
    );
  };
  const rule = dim(widths.map((w) => '─'.repeat(w)).join('─┼─'));
  const [head, ...body] = cells;
  return [...line(head ?? [], true), rule, ...body.flatMap((row) => line(row, false))];
}

/** Styled rows of `markdown`, each at most `width` columns wide. */
export function renderMarkdown(markdown: string, width: number): string[] {
  const tokens = new Lexer({ gfm: true }).lex(markdown);
  const rows = blocks(tokens, Math.max(1, width));
  while (rows.length > 0 && rows[rows.length - 1] === '') rows.pop();
  while (rows.length > 0 && rows[0] === '') rows.shift();
  return rows.length === 0 ? [''] : rows;
}
