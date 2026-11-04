// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

/**
 * A small Markdown reader for model answers. It produces a plain block tree
 * that the chat view turns into DOM nodes with textContent: nothing in an
 * answer is ever parsed as HTML. Covers what models write: headings,
 * paragraphs, fenced code, lists, quotes, rules, tables, and inline code,
 * bold, italics and links (http/https only).
 */

export type Inline =
  | { t: 'text'; s: string }
  | { t: 'code'; s: string }
  | { t: 'strong'; c: Inline[] }
  | { t: 'em'; c: Inline[] }
  | { t: 'link'; c: Inline[]; href: string };

export interface ListItem {
  c: Inline[];
  /** Nesting level from the indentation (0 = top). */
  depth: number;
}

export type Block =
  | { t: 'p'; c: Inline[] }
  | { t: 'h'; level: number; c: Inline[] }
  | { t: 'code'; lang: string; s: string }
  | { t: 'list'; ordered: boolean; start: number; items: ListItem[] }
  | { t: 'quote'; c: Inline[] }
  | { t: 'hr' }
  | { t: 'table'; head: Inline[][]; rows: Inline[][][] };

const FENCE = /^\s*(`{3,}|~{3,})\s*([\w+#.-]*)/;
const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
const RULE = /^\s*([-*_])(?:\s*\1){2,}\s*$/;
const BULLET = /^(\s*)[-*+]\s+(.*)$/;
const NUMBERED = /^(\s*)(\d{1,9})[.)]\s+(.*)$/;
const QUOTE = /^\s*>\s?(.*)$/;
const TABLE_RULE = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;

function cells(line: string): string[] {
  let row = line.trim();
  if (row.startsWith('|')) row = row.slice(1);
  if (row.endsWith('|') && !row.endsWith('\\|')) row = row.slice(0, -1);
  return row.split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'));
}

function startsBlock(line: string, next: string | undefined): boolean {
  return (
    FENCE.test(line) ||
    HEADING.test(line) ||
    RULE.test(line) ||
    BULLET.test(line) ||
    NUMBERED.test(line) ||
    QUOTE.test(line) ||
    (line.includes('|') && next !== undefined && TABLE_RULE.test(next))
  );
}

export function parseMarkdown(text: string): Block[] {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const blocks: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i] ?? '';
    if (line.trim() === '') {
      i++;
      continue;
    }
    const fence = FENCE.exec(line);
    if (fence) {
      const marker = fence[1] ?? '```';
      // Only a line of the fence character alone (at least as long) closes the
      // block, so "```python" inside a "```markdown" block stays inside it.
      const closing = (l: string): boolean => {
        const t = l.trim();
        return t.length >= marker.length && t === (marker[0] ?? '`').repeat(t.length);
      };
      const body: string[] = [];
      i++;
      // An unclosed fence (still streaming) runs to the end.
      while (i < lines.length && !closing(lines[i] ?? '')) {
        body.push(lines[i] ?? '');
        i++;
      }
      const closed = i < lines.length;
      i++;
      // A fence just opened at the end shows nothing yet.
      if (closed || body.length > 0) {
        blocks.push({ t: 'code', lang: fence[2] ?? '', s: body.join('\n') });
      }
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      blocks.push({ t: 'h', level: (heading[1] ?? '#').length, c: parseInline(heading[2] ?? '') });
      i++;
      continue;
    }
    if (RULE.test(line)) {
      blocks.push({ t: 'hr' });
      i++;
      continue;
    }
    if (line.includes('|') && i + 1 < lines.length && TABLE_RULE.test(lines[i + 1] ?? '')) {
      const head = cells(line).map(parseInline);
      const rows: Inline[][][] = [];
      i += 2;
      while (i < lines.length && (lines[i] ?? '').includes('|') && (lines[i] ?? '').trim() !== '') {
        rows.push(cells(lines[i] ?? '').map(parseInline));
        i++;
      }
      blocks.push({ t: 'table', head, rows });
      continue;
    }
    const bullet = BULLET.exec(line);
    const numbered = NUMBERED.exec(line);
    if (bullet || numbered) {
      const ordered = !bullet;
      const start = numbered ? Number(numbered[2]) : 1;
      const items: ListItem[] = [];
      while (i < lines.length) {
        const current = lines[i] ?? '';
        const b = BULLET.exec(current);
        const n = NUMBERED.exec(current);
        const match = ordered ? n : b;
        if (match) {
          const indent = (match[1] ?? '').replace(/\t/g, '  ').length;
          const content = ordered ? (n?.[3] ?? '') : (b?.[2] ?? '');
          items.push({ c: parseInline(content), depth: Math.min(4, Math.floor(indent / 2)) });
          i++;
          continue;
        }
        // A nested list of the other kind stays inside this one.
        if ((b || n) && /^\s+/.test(current)) {
          const m = (b ?? n) as RegExpExecArray;
          const indent = (m[1] ?? '').replace(/\t/g, '  ').length;
          const content = b ? (b[2] ?? '') : (n?.[3] ?? '');
          items.push({ c: parseInline(content), depth: Math.min(4, Math.floor(indent / 2)) });
          i++;
          continue;
        }
        // Indented continuation lines belong to the previous item.
        if (current.trim() !== '' && /^\s{2,}/.test(current) && items.length > 0) {
          const last = items[items.length - 1] as ListItem;
          last.c.push({ t: 'text', s: '\n' }, ...parseInline(current.trim()));
          i++;
          continue;
        }
        break;
      }
      blocks.push({ t: 'list', ordered, start, items });
      continue;
    }
    if (QUOTE.test(line)) {
      const body: string[] = [];
      while (i < lines.length && QUOTE.test(lines[i] ?? '')) {
        body.push(QUOTE.exec(lines[i] ?? '')?.[1] ?? '');
        i++;
      }
      blocks.push({ t: 'quote', c: parseInline(body.join('\n')) });
      continue;
    }
    const body: string[] = [line];
    i++;
    while (
      i < lines.length &&
      (lines[i] ?? '').trim() !== '' &&
      !startsBlock(lines[i] ?? '', lines[i + 1])
    ) {
      body.push(lines[i] ?? '');
      i++;
    }
    blocks.push({ t: 'p', c: parseInline(body.join('\n')) });
  }
  return blocks;
}

const SAFE_LINK = /^https?:\/\/[^\s]+$/i;

/** Inline markup: `code`, **bold**, __bold__, *italic*, _italic_, [text](url). */
export function parseInline(text: string): Inline[] {
  const out: Inline[] = [];
  let plain = '';
  const flush = (): void => {
    if (plain !== '') out.push({ t: 'text', s: plain });
    plain = '';
  };
  let i = 0;
  while (i < text.length) {
    const ch = text[i] as string;
    if (ch === '\\' && i + 1 < text.length && /[\\`*_[\]()#|>~-]/.test(text[i + 1] ?? '')) {
      plain += text[i + 1];
      i += 2;
      continue;
    }
    if (ch === '`') {
      let ticks = 1;
      while (text[i + ticks] === '`') ticks++;
      const fence = '`'.repeat(ticks);
      const end = text.indexOf(fence, i + ticks);
      if (end > i) {
        flush();
        out.push({ t: 'code', s: text.slice(i + ticks, end).trim() });
        i = end + ticks;
        continue;
      }
    }
    if ((ch === '*' || ch === '_') && text[i + 1] === ch) {
      const marker = ch + ch;
      const end = text.indexOf(marker, i + 2);
      if (end > i + 2) {
        flush();
        out.push({ t: 'strong', c: parseInline(text.slice(i + 2, end)) });
        i = end + 2;
        continue;
      }
    }
    if (ch === '*' || (ch === '_' && !/\w/.test(text[i - 1] ?? ''))) {
      const end = text.indexOf(ch, i + 1);
      const inner = end > i + 1 ? text.slice(i + 1, end) : '';
      if (
        inner !== '' &&
        !/^\s|\s$/.test(inner) &&
        !(ch === '_' && /\w/.test(text[end + 1] ?? ''))
      ) {
        flush();
        out.push({ t: 'em', c: parseInline(inner) });
        i = end + 1;
        continue;
      }
    }
    if (ch === '[') {
      const close = text.indexOf('](', i + 1);
      const end = close > i ? text.indexOf(')', close + 2) : -1;
      if (close > i && end > close) {
        const label = text.slice(i + 1, close);
        const href = text.slice(close + 2, end).trim();
        flush();
        if (SAFE_LINK.test(href)) out.push({ t: 'link', c: parseInline(label), href });
        else out.push(...parseInline(label), { t: 'text', s: ` (${href})` });
        i = end + 1;
        continue;
      }
    }
    plain += ch;
    i++;
  }
  flush();
  return out;
}
