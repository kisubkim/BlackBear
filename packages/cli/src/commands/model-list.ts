// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { ExitCode } from '../io.js';
import { createProvider } from '@blackbear/engine';
import type { Runtime, RuntimeDeps } from '@blackbear/engine';

export async function modelList(
  runtime: Runtime,
  json: boolean,
  deps: RuntimeDeps = {},
): Promise<number> {
  const { provider, model } = createProvider(runtime, deps, false);
  const models = await provider.listModels();
  const { io } = runtime;
  if (json) {
    io.stdout.write(`${JSON.stringify({ provider: provider.label, models }, null, 2)}\n`);
    return ExitCode.Ok;
  }
  io.stdout.write(`${provider.label}\n`);
  if (models.length === 0) io.stdout.write('  (모델 없음)\n');
  for (const m of models) {
    io.stdout.write(
      `  ${m.id === model ? '*' : ' '} ${m.id}${m.ownedBy ? `  (${m.ownedBy})` : ''}\n`,
    );
  }
  return ExitCode.Ok;
}
