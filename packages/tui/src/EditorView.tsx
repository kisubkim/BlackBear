// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { Box, Text } from 'ink';
import { cursorPosition, lines } from './editor.js';
import type { EditorState } from './editor.js';

export interface EditorViewProps {
  state: EditorState;
  placeholder: string;
  /** Dimmed while a turn is running (typing is still allowed). */
  dimmed: boolean;
  /** No cursor while keys go elsewhere (a dialog is open). */
  hideCursor?: boolean;
}

/** Pasted image and file markers (`[이미지 N]`, `[파일: …]`, see App) are shown in cyan. */
const IMAGE_MARKER = /(\[이미지 \d+\]|\[파일: [^\]]+\])/;

function Segment({ text, dimmed }: { text: string; dimmed: boolean }) {
  if (!IMAGE_MARKER.test(text)) return <Text dimColor={dimmed}>{text}</Text>;
  return (
    <>
      {text.split(IMAGE_MARKER).map((part, i) =>
        i % 2 === 1 ? (
          <Text key={i} color="cyanBright" dimColor={dimmed}>
            {part}
          </Text>
        ) : (
          <Text key={i} dimColor={dimmed}>
            {part}
          </Text>
        ),
      )}
    </>
  );
}

/** Multi-line input with an inverse-video cursor. Long lines wrap via Ink. */
export function EditorView({ state, placeholder, dimmed, hideCursor = false }: EditorViewProps) {
  const all = lines(state);
  const { line: cursorLine, column } = cursorPosition(state);
  return (
    <Box flexDirection="column">
      {all.map((text, i) => {
        const prefix = i === 0 ? '❯ ' : '  ';
        const isCursorLine = i === cursorLine;
        const cs = Array.from(text);
        const before = isCursorLine ? cs.slice(0, column).join('') : text;
        const at = isCursorLine ? (cs[column] ?? ' ') : '';
        const after = isCursorLine ? cs.slice(column + 1).join('') : '';
        const showPlaceholder = state.text === '' && i === 0;
        // Each segment carries its own style. Nesting dim around the bold prompt
        // does not work: the bold reset (SGR 22) also ends dim, and Ink does not
        // re-apply a nested dim, so the placeholder came out bright while busy.
        return (
          <Text key={i}>
            <Text color="green" bold>
              {prefix}
            </Text>
            <Segment text={before} dimmed={dimmed} />
            {isCursorLine ? (
              <Text inverse={!hideCursor} dimColor={dimmed}>
                {at}
              </Text>
            ) : null}
            <Segment text={after} dimmed={dimmed} />
            {showPlaceholder ? <Text dimColor>{placeholder}</Text> : null}
          </Text>
        );
      })}
    </Box>
  );
}
