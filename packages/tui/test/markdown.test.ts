// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { describe, expect, it } from 'vitest';
import { renderMarkdown, stripAnsi, textWidth } from '@blackbear/tui';

const ESC = String.fromCharCode(27);
const plain = (md: string, width = 60): string[] => renderMarkdown(md, width).map(stripAnsi);

describe('renderMarkdown', () => {
  it('drops markup characters and styles instead', () => {
    const rows = renderMarkdown('### 2. 기독교\n**굵게**와 *기울임*, `코드`', 60);
    expect(rows.map(stripAnsi)).toEqual(['2. 기독교', '굵게와 기울임, 코드']);
    expect(rows[0]).toContain(`${ESC}[1m`); // heading is bold
    expect(rows[1]).toContain(`${ESC}[1m굵게${ESC}[22m`);
    expect(rows[1]).toContain(`${ESC}[3m기울임${ESC}[23m`);
  });

  it('makes Korean bold work where CommonMark gives up (punctuation + Hangul)', () => {
    const rows = renderMarkdown(
      "신앙은 **'민중의 신앙'**에 가깝고 **천주교(Catholicism)**로 나뉩니다",
      80,
    );
    expect(stripAnsi(rows[0] ?? '')).toBe(
      "신앙은 '민중의 신앙'에 가깝고 천주교(Catholicism)로 나뉩니다",
    );
    expect(rows[0]).toContain(`${ESC}[1m'민중의 신앙'${ESC}[22m`);
    expect(rows[0]).toContain(`${ESC}[1m천주교(Catholicism)${ESC}[22m`);
    // A lone pair of asterisks is left alone.
    expect(plain('2 ** 10 은 1024')).toEqual(['2 ** 10 은 1024']);
  });

  it('keeps line breaks inside a paragraph and one blank line between blocks', () => {
    expect(plain('첫 줄\n둘째 줄\n\n\n\n다음 문단')).toEqual(['첫 줄', '둘째 줄', '', '다음 문단']);
  });

  it('renders lists with bullets, numbers and hanging indents', () => {
    expect(plain('- 사과\n- 배\n  - 신고배\n\n1. 하나\n2. 둘')).toEqual([
      '• 사과',
      '• 배',
      '  ◦ 신고배',
      '',
      '1. 하나',
      '2. 둘',
    ]);
    // A long item wraps under its text, not under the bullet.
    expect(plain('- 가나다 라마바 사아자 차카타', 12)).toEqual([
      '• 가나다',
      '  라마바',
      '  사아자',
      '  차카타',
    ]);
  });

  it('shows code blocks on a band with the language, nothing added at the left', () => {
    // Copied rows are exactly the code (the band's trailing spaces are trimmed on copy).
    expect(plain('```ts\nif (a) {\n  b();\n}\n```', 20).map((r) => r.trimEnd())).toEqual([
      'ts',
      'if (a) {',
      '  b();',
      '}',
    ]);
    const rows = renderMarkdown('```\ndir\n```', 20);
    expect(stripAnsi(rows[0] ?? '')).toBe(`dir${' '.repeat(17)}`);
    expect(rows[0]).toContain('[48;5;236');
  });

  it('renders quotes, rules and links', () => {
    expect(plain('> 인용문\n\n---\n\n[문서](https://docs.example.com)')).toEqual([
      '│ 인용문',
      '',
      '─'.repeat(40),
      '',
      '문서 (https://docs.example.com)',
    ]);
  });

  it('aligns tables by display width (Hangul = 2 columns)', () => {
    const rows = plain('| 이름 | 수 |\n|---|--:|\n| 사과 | 1 |\n| apple | 12 |');
    expect(rows).toEqual(['이름  │ 수', '──────┼───', '사과  │  1', 'apple │ 12']);
  });

  it('turns <br> into line breaks, also inside table cells', () => {
    expect(plain('첫째<br>둘째')).toEqual(['첫째', '둘째']);
    expect(plain('| 기능 | 내용 |\n|---|---|\n| TUI | - 전체 화면<br>- 스트리밍 |')).toEqual([
      '기능 │ 내용',
      '─────┼────────────',
      'TUI  │ - 전체 화면',
      '     │ - 스트리밍',
    ]);
  });

  it('wraps long cells within their column when the table is wider than the screen', () => {
    const md = `| 항목 | 설명 |\n|---|---|\n| a | ${'아주 긴 설명 '.repeat(10).trim()} |\n| b | 짧음 |`;
    const rows = plain(md, 30);
    for (const row of rows) expect(textWidth(row)).toBeLessThanOrEqual(30);
    expect(rows.join('')).not.toContain('…');
    // Every word is shown; continuation rows keep the column separator.
    expect(rows.join(' ').match(/설명/g)?.length).toBe(11);
    expect(rows.filter((r) => r.startsWith('     │ ')).length).toBeGreaterThan(1);
    expect(rows.at(-1)).toBe('b    │ 짧음');
  });

  it('never produces a row wider than the given width', () => {
    const md = [
      '# 아주 긴 제목 '.repeat(8),
      '- 목록 항목인데 내용이 길어서 여러 줄로 넘어가야 하는 경우 '.repeat(3),
      '> 인용 '.repeat(30),
      '```\n' + 'x'.repeat(100) + '\n```',
    ].join('\n\n');
    for (const width of [20, 37, 80]) {
      for (const row of plain(md, width)) expect(textWidth(row)).toBeLessThanOrEqual(width);
    }
  });

  it('leaves unfinished markup of a streaming answer as plain text', () => {
    expect(plain('**굵게 쓰는 중')).toEqual(['**굵게 쓰는 중']);
    // An unclosed code fence is already a code block.
    expect(plain('설명\n```py\nprint(1)').map((r) => r.trimEnd())).toEqual([
      '설명',
      'py',
      'print(1)',
    ]);
  });

  it('shows HTML-like text as typed', () => {
    expect(plain('a &lt; b && c > d')).toEqual(['a < b && c > d']);
  });
});
