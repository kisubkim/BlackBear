// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { Buffer } from 'node:buffer';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkSkills, folderEntries, packSkills, readSkillsZip } from '../skills-zip.mjs';
import { readSkills, skillsOf, writeSkills } from '../console/console.mjs';

const md = (name: string, description = `${name} 설명`): Buffer =>
  Buffer.from(`---\nname: ${name}\ndescription: ${description}\n---\n\n${name} 지시문\n`);

describe('company skills zip (ADR 0029)', () => {
  it('packs the example skills the same way each time and reads them back', () => {
    const examples = join(import.meta.dirname, '..', '..', '..', 'examples', 'skills');
    const entries = folderEntries(examples);
    const zip = packSkills(entries);
    expect(packSkills(folderEntries(examples)).equals(zip)).toBe(true);
    const back = readSkillsZip(zip);
    expect(back.map((e) => e.path)).toEqual([
      'code-review/SKILL.md',
      'commit-message/SKILL.md',
      'commit-message/examples.md',
    ]);
    expect(
      back[1]?.data.equals(entries.find((e) => e.path === 'commit-message/SKILL.md')!.data),
    ).toBe(true);
  });

  it('refuses what would not be a skill', () => {
    expect(() => checkSkills([{ path: 'a/SKILL.md', data: Buffer.from('앞부분 없음') }])).toThrow(
      'a:',
    );
    expect(() => checkSkills([{ path: 'a/SKILL.md', data: md('b') }])).toThrow('폴더 이름');
    expect(() => checkSkills([{ path: 'a/notes.md', data: Buffer.from('x') }])).toThrow(
      'SKILL.md가 없습니다',
    );
    expect(() => checkSkills([{ path: '../a/SKILL.md', data: md('a') }])).toThrow('경로');
  });

  it('lets the console add, change and remove skills in policy/skills.zip', () => {
    const root = mkdtempSync(join(tmpdir(), 'bb-console-skills-'));
    expect(readSkills(root)).toEqual([]);
    writeSkills(root, [
      { path: 'review/SKILL.md', data: md('review') },
      { path: 'review/checklist.md', data: Buffer.from('- 테스트') },
    ]);
    expect(skillsOf(readSkills(root))).toEqual([
      {
        name: 'review',
        description: 'review 설명',
        body: 'review 지시문',
        files: ['checklist.md'],
      },
    ]);
    writeSkills(root, []);
    expect(existsSync(join(root, 'policy', 'skills.zip'))).toBe(false);
  });
});
