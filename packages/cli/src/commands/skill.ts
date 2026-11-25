// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import {
  installSkills,
  installedSkills,
  previewSkills,
  removeSkill,
  updateSkills,
} from '@blackbear/engine';
import type { Runtime } from '@blackbear/engine';
import { ExitCode } from '../io.js';

/**
 * A person's skills from an address (ADR 0038), for `blackbear skill ...`
 * and the TUI's `/skill add|update|remove`. A skill is instructions the model
 * follows, so what an address holds is shown before it is put in place.
 */

/** `add`: without `confirmed`, only shows what the address holds. */
export async function skillAddText(
  runtime: Runtime,
  url: string,
  confirmed: boolean,
  again: string,
  fetchImpl?: typeof fetch,
): Promise<string> {
  const preview = await previewSkills(runtime, url, fetchImpl);
  const list = preview.skills.map(
    (s) => `  - ${s.name}: ${s.description} (파일 ${s.files.length}개)`,
  );
  if (preview.conflicts.length > 0) {
    return [
      `${url} 에 스킬 ${preview.skills.length}개:`,
      ...list,
      `같은 이름의 스킬이 이미 있어 넣지 않습니다(직접 만들었거나 다른 주소): ${preview.conflicts.join(', ')}`,
    ].join('\n');
  }
  if (!confirmed) {
    return [
      `${url} 에 스킬 ${preview.skills.length}개가 있습니다:`,
      ...list,
      '스킬은 모델이 따르는 지시문입니다. 믿을 수 있는 곳의 것만 넣으세요.',
      `넣으려면: ${again}`,
    ].join('\n');
  }
  const names = await installSkills(runtime, url, fetchImpl);
  return `내 스킬 폴더에 넣었습니다: ${names.join(', ')}. 바뀐 것은 skill update 로 다시 받습니다.`;
}

export async function skillUpdateText(
  runtime: Runtime,
  name: string | undefined,
  fetchImpl?: typeof fetch,
): Promise<string> {
  return (await updateSkills(runtime, name, fetchImpl)).join('\n');
}

export async function skillRemoveText(runtime: Runtime, name: string): Promise<string> {
  await removeSkill(runtime, name);
  return `지웠습니다: ${name}`;
}

export function skillSourcesText(runtime: Runtime): string {
  const list = installedSkills(runtime);
  if (list.length === 0) return '주소에서 받은 스킬이 없습니다.';
  return [
    '주소에서 받은 스킬:',
    ...list.map(
      (s) =>
        `  ${s.name}  ${s.source.url}  (${new Date(s.source.installedAt).toLocaleDateString('ko-KR')} 받음)`,
    ),
  ].join('\n');
}

/** `blackbear skill add|update|remove|sources`. */
export async function skillCommand(
  runtime: Runtime,
  action: 'add' | 'update' | 'remove' | 'sources',
  arg: string | undefined,
  yes: boolean,
  fetchImpl?: typeof fetch,
): Promise<number> {
  const { io } = runtime;
  try {
    let text: string;
    if (action === 'add') {
      text = await skillAddText(
        runtime,
        arg ?? '',
        yes,
        `blackbear skill add ${arg ?? ''} --yes`,
        fetchImpl,
      );
    } else if (action === 'update') text = await skillUpdateText(runtime, arg, fetchImpl);
    else if (action === 'remove') text = await skillRemoveText(runtime, arg ?? '');
    else text = skillSourcesText(runtime);
    io.stdout.write(`${text}\n`);
    return ExitCode.Ok;
  } catch (error) {
    io.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    return ExitCode.Failure;
  }
}
