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
}

/** Multi-line input with an inverse-video cursor. Long lines wrap via Ink. */
export function EditorView({ state, placeholder, dimmed }: EditorViewProps) {
  const all = lines(state);
  const { line: cursorLine, column } = cursorPosition(state);
  return (
    <Box flexDirection="column">
      {all.map((text, i) => {
        const prefix = i === 0 ? '› ' : '  ';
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
            <Text dimColor={dimmed}>{before}</Text>
            {isCursorLine ? (
              <Text inverse dimColor={dimmed}>
                {at}
              </Text>
            ) : null}
            <Text dimColor={dimmed}>{after}</Text>
            {showPlaceholder ? <Text dimColor>{placeholder}</Text> : null}
          </Text>
        );
      })}
    </Box>
  );
}
