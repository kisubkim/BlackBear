// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

/**
 * Bounds two text caches in Ink 6.8.0 (MIT) that never shrink: every distinct
 * string drawn on screen stayed in memory for good (`build/measure-text.js`,
 * `build/wrap-text.js`). Blackbear redraws changing lines all the time
 * (activity time, context %, an answer growing every 40 ms while streaming),
 * so a long session kept growing.
 *
 * Nothing in node_modules is changed: the source is rewritten when it is
 * loaded, by the bundler (bundle.mjs) and by a Node load hook for development
 * runs (ink-hooks.mjs). Only the exact expected lines are replaced; another
 * Ink version is left as it is. Ink's license notice is unchanged.
 */

export const INK_CACHE_MAX_ENTRIES = 2000;
export const INK_PATCH_FILE = /[\\/]ink[\\/]build[\\/](measure-text|wrap-text)\.js$/;

const PATCHES = {
  'measure-text': [
    [
      '    cache.set(text, dimensions);',
      `    if (cache.size >= ${INK_CACHE_MAX_ENTRIES}) cache.clear();\n    cache.set(text, dimensions);`,
    ],
  ],
  'wrap-text': [
    ['const cache = {};', 'let cache = {};\nlet cacheSize = 0;'],
    [
      '    cache[cacheKey] = wrappedText;',
      `    if (++cacheSize > ${INK_CACHE_MAX_ENTRIES}) {\n        cache = {};\n        cacheSize = 1;\n    }\n    cache[cacheKey] = wrappedText;`,
    ],
  ],
};

/** The patched source, or null when the file is not one of the two or does not match. */
export function patchInkSource(path, source) {
  const match = INK_PATCH_FILE.exec(path);
  if (!match) return null;
  const steps = PATCHES[match[1]];
  if (!steps.every(([from]) => source.includes(from))) return null;
  return steps.reduce((text, [from, to]) => text.replace(from, to), source);
}
