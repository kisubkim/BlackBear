// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { describe, expect, it } from 'vitest';
import { mermaidBlocks, mermaidToText, renderMarkdown, stripAnsi, textWidth } from '@blackbear/tui';

const FLOW = 'flowchart LR\n  A["기능 브랜치"] --> B["검증"]\n  B --> C[병합]';

describe('Mermaid as text (in answers)', () => {
  it('draws a flowchart with Hangul labels inside aligned boxes', () => {
    const lines = mermaidToText(FLOW, 100);
    expect(lines).not.toBeNull();
    const text = (lines ?? []).join('\n');
    expect(text).toContain('기능 브랜치');
    expect(text).toContain('검증');
    // Box borders above, beside and below a label line up (wide characters count twice).
    const label = (lines ?? []).find((l) => l.includes('기능 브랜치')) ?? '';
    const top = (lines ?? []).find((l) => l.startsWith('┌')) ?? '';
    expect(textWidth(label.slice(0, label.indexOf('├') + 1))).toBe(
      textWidth(top.slice(0, top.indexOf('┐') + 1)),
    );
  });

  it('draws a sequence diagram and gives up on what it cannot draw or what is too wide', () => {
    expect(mermaidToText('sequenceDiagram\n  사용자->>에이전트: 질문', 100)?.join('\n')).toContain(
      '질문',
    );
    expect(mermaidToText('pie title 비율\n  "A" : 1', 100)).toBeNull();
    expect(mermaidToText(FLOW, 10)).toBeNull();
  });

  it('shows the drawing in Markdown, or the source with a hint', () => {
    const drawn = renderMarkdown(`보세요\n\n\`\`\`mermaid\n${FLOW}\n\`\`\``, 100).map(stripAnsi);
    expect(drawn.join('\n')).toContain('┌');
    expect(drawn.at(-1)).toContain('/diagram');
    const source = renderMarkdown('```mermaid\npie title 비율\n  "A" : 1\n```', 100).map(stripAnsi);
    expect(source[0]).toContain('글자로 그릴 수 없어 원문');
    expect(source.join('\n')).toContain('pie title 비율');
  });

  it('finds the Mermaid blocks of the answers, oldest first', () => {
    expect(
      mermaidBlocks([
        { role: 'user', content: '```mermaid\nflowchart LR\n  X --> Y\n```' },
        {
          role: 'assistant',
          content: `첫째\n\`\`\`mermaid\n${FLOW}\n\`\`\`\n둘째\n\`\`\`Mermaid \nsequenceDiagram\n  A->>B: hi\n\`\`\``,
        },
        { role: 'assistant', content: '```ts\nconst a = 1;\n```' },
      ]),
    ).toEqual([FLOW, 'sequenceDiagram\n  A->>B: hi']);
  });
});
