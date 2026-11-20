// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BUILTIN_SENSITIVE_PATTERNS, SensitivePathMatcher } from '@blackbear/policy';
import { loadSkills, parseSkill, skillsSection, useSkillTool } from '@blackbear/tools';
import type { SkillInfo, ToolContext } from '@blackbear/tools';

const skillText = (name: string, description: string, body = '지시문'): string =>
  `---\nname: ${name}\ndescription: "${description}"\n---\n\n${body}\n`;

function folder(skills: Record<string, string>, extra: Record<string, string> = {}): string {
  const root = mkdtempSync(join(tmpdir(), 'bb-skills-'));
  for (const [dir, text] of Object.entries(skills)) {
    mkdirSync(join(root, dir), { recursive: true });
    writeFileSync(join(root, dir, 'SKILL.md'), text);
  }
  for (const [path, text] of Object.entries(extra)) {
    mkdirSync(join(root, path, '..'), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

const files = new SensitivePathMatcher(BUILTIN_SENSITIVE_PATTERNS);
const ctxWith = (skills: SkillInfo[]): ToolContext =>
  ({
    signal: new AbortController().signal,
    workspaceRoot: tmpdir(),
    files,
    skills: { list: () => skills },
  }) as unknown as ToolContext;

describe('skills (ADR 0029)', () => {
  it('reads the front matter and refuses what is not a skill', () => {
    expect(parseSkill(skillText('commit-message', '커밋 메시지 쓰기', '## 할 일'))).toEqual({
      name: 'commit-message',
      description: '커밋 메시지 쓰기',
      body: '## 할 일',
    });
    expect(parseSkill('# 앞부분 없음')).toHaveProperty('error');
    expect(parseSkill(skillText('Bad Name', 'x'))).toHaveProperty('error');
    expect(parseSkill('---\nname: x\n---\n본문')).toHaveProperty('error');
  });

  it('takes the first skill of a name (company before user before project), skips broken ones', async () => {
    const admin = folder({ review: skillText('review', '회사 리뷰') });
    const user = folder({
      review: skillText('review', '내 리뷰'),
      notes: skillText('notes', '메모'),
      broken: '앞부분 없음',
      hidden: skillText('hidden', '끈 스킬'),
    });
    const { skills, problems } = await loadSkills(
      [
        { source: 'admin', dir: admin },
        { source: 'user', dir: user },
        { source: 'project', dir: join(user, 'none') },
      ],
      { disabled: ['hidden'] },
    );
    expect(skills.map((s) => [s.name, s.source, s.description])).toEqual([
      ['review', 'admin', '회사 리뷰'],
      ['notes', 'user', '메모'],
    ]);
    expect(problems.join('\n')).toContain('broken');
    expect(skillsSection(skills)).toContain('- review (회사): 회사 리뷰');
    expect(skillsSection([])).toBeNull();
  });

  it('gives the instructions with the other files, and reads only inside the skill', async () => {
    const root = folder(
      { review: skillText('review', '리뷰', '체크리스트를 따르세요') },
      {
        'review/checklist.md': '- 테스트가 있는가',
        'review/.env': 'TOKEN=secret',
        'outside.txt': '밖의 파일',
      },
    );
    const { skills } = await loadSkills([{ source: 'user', dir: root }]);
    const ctx = ctxWith(skills);
    const main = await useSkillTool.execute({ name: 'review' }, ctx);
    expect(main).toContain('체크리스트를 따르세요');
    expect(main).toContain('checklist.md');
    expect(main).not.toContain('.env');
    expect(await useSkillTool.execute({ name: 'review', file: 'checklist.md' }, ctx)).toContain(
      '테스트가 있는가',
    );
    await expect(
      useSkillTool.execute({ name: 'review', file: '../outside.txt' }, ctx),
    ).rejects.toThrow('상대 경로');
    await expect(useSkillTool.execute({ name: 'review', file: '.env' }, ctx)).rejects.toThrow(
      '민감 파일',
    );
    await expect(useSkillTool.execute({ name: 'nope' }, ctx)).rejects.toThrow('있는 스킬: review');
  });
});
