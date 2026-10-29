// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

/**
 * `node --import ./tools/build/ink-hooks.mjs …`: applies ink-patch.mjs when
 * Ink's two cache modules are loaded (development runs and the leak check;
 * the release bundle is patched by bundle.mjs instead).
 */

import { Buffer } from 'node:buffer';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';
import { INK_PATCH_FILE, patchInkSource } from './ink-patch.mjs';

registerHooks({
  load(url, context, nextLoad) {
    const result = nextLoad(url, context);
    if (!url.startsWith('file:') || !INK_PATCH_FILE.test(url)) return result;
    const source =
      typeof result.source === 'string'
        ? result.source
        : Buffer.from(result.source).toString('utf8');
    const patched = patchInkSource(fileURLToPath(url), source);
    return patched === null ? result : { ...result, source: patched };
  },
});
