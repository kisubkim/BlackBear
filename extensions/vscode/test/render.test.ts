// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { describe, expect, it } from 'vitest';
import { capDiffLines, lineDiff } from '@blackbear/tools';
import { parseInline, parseMarkdown } from '../src/markdown.js';
import { applyHunks } from '../src/patch.js';

describe('parseMarkdown', () => {
  it('reads the blocks models write', () => {
    const blocks = parseMarkdown(
      [
        '# 제목',
        '',
        '첫 줄',
        '둘째 줄',
        '',
        '```ts',
        'const a = 1;',
        '```',
        '- 하나',
        '  - 안쪽',
        '- 둘',
        '',
        '3. 셋',
        '4. 넷',
        '> 인용',
        '---',
        '| 이름 | 값 |',
        '| --- | ---: |',
        '| a | 1 |',
      ].join('\n'),
    );
    expect(blocks.map((b) => b.t)).toEqual([
      'h',
      'p',
      'code',
      'list',
      'list',
      'quote',
      'hr',
      'table',
    ]);
    expect(blocks[1]).toEqual({ t: 'p', c: [{ t: 'text', s: '첫 줄\n둘째 줄' }] });
    expect(blocks[2]).toEqual({ t: 'code', lang: 'ts', s: 'const a = 1;' });
    expect(blocks[3]).toMatchObject({
      ordered: false,
      items: [{ depth: 0 }, { depth: 1 }, { depth: 0 }],
    });
    expect(blocks[4]).toMatchObject({ ordered: true, start: 3 });
    expect(blocks[7]).toMatchObject({
      head: [[{ t: 'text', s: '이름' }], [{ t: 'text', s: '값' }]],
      rows: [[[{ t: 'text', s: 'a' }], [{ t: 'text', s: '1' }]]],
    });
  });

  it('keeps an unclosed code fence open while the answer streams', () => {
    expect(parseMarkdown('보세요\n```py\nprint(1)')).toEqual([
      { t: 'p', c: [{ t: 'text', s: '보세요' }] },
      { t: 'code', lang: 'py', s: 'print(1)' },
    ]);
  });

  it('closes a fence only on a bare fence line, as CommonMark does', () => {
    const blocks = parseMarkdown(
      [
        '```markdown',
        '## 예시',
        '```python',
        'print(1)',
        '```',
        '',
        '| a | b |',
        '| - | - |',
        '| 1 | 2 |',
        '```',
      ].join('\n'),
    );
    expect(blocks.map((b) => b.t)).toEqual(['code', 'table']);
    expect(blocks[0]).toEqual({ t: 'code', lang: 'markdown', s: '## 예시\n```python\nprint(1)' });
  });

  it('reads inline code, bold, italics and safe links', () => {
    expect(parseInline('`a*b*` **굵게** *기울임* snake_case_name')).toEqual([
      { t: 'code', s: 'a*b*' },
      { t: 'text', s: ' ' },
      { t: 'strong', c: [{ t: 'text', s: '굵게' }] },
      { t: 'text', s: ' ' },
      { t: 'em', c: [{ t: 'text', s: '기울임' }] },
      { t: 'text', s: ' snake_case_name' },
    ]);
    expect(parseInline('[문서](https://docs.corp.local/x)')).toEqual([
      { t: 'link', c: [{ t: 'text', s: '문서' }], href: 'https://docs.corp.local/x' },
    ]);
  });

  it('never makes a link of anything but http(s), and keeps HTML as text', () => {
    expect(parseInline('[눌러](javascript:alert(1))')).not.toContainEqual(
      expect.objectContaining({ t: 'link' }),
    );
    expect(parseInline('[f](file:///etc/passwd)').some((n) => n.t === 'link')).toBe(false);
    expect(parseMarkdown('<img src=x onerror=alert(1)>')).toEqual([
      { t: 'p', c: [{ t: 'text', s: '<img src=x onerror=alert(1)>' }] },
    ]);
  });
});

describe('applyHunks', () => {
  const before = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l'].join('\n') + '\n';
  const after =
    ['a', 'B', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'x', 'k', 'l', 'm'].join('\n') + '\n';

  it('turns the file back into its old content and forward into the new one', () => {
    const { lines } = lineDiff(before, after);
    expect(lines.filter((l) => l.startsWith('@@'))).toHaveLength(2);
    expect(applyHunks(after, lines, 'reverse')).toBe(before);
    expect(applyHunks(before, lines, 'forward')).toBe(after);
  });

  it('handles new and emptied files', () => {
    const created = lineDiff('', 'one\ntwo\n').lines;
    expect(applyHunks('', created, 'forward')).toBe('one\ntwo');
    expect(applyHunks('one\ntwo\n', created, 'reverse')).toBe('');
  });

  it('gives up when the file no longer matches or the preview was cut', () => {
    const { lines } = lineDiff(before, after);
    expect(applyHunks(after.replace('c\n', 'C\n'), lines, 'reverse')).toBeNull();
    const long = lineDiff('', `${Array.from({ length: 500 }, (_, i) => `l${i}`).join('\n')}\n`);
    expect(applyHunks('', capDiffLines(long.lines), 'forward')).toBeNull();
    expect(applyHunks('x', [], 'forward')).toBeNull();
  });
});
