// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  Agent,
  Conversation,
  EventDispatcher,
  initPrompt,
  projectSection,
  savePrompt,
  sessionRecordPath,
} from '@blackbear/core';
import { BUILTIN_SENSITIVE_PATTERNS, SensitivePathMatcher } from '@blackbear/policy';
import { MockProvider } from '@blackbear/providers';
import { NO_PROJECT_FILES, ToolRegistry, builtinTools, readProjectFiles } from '@blackbear/tools';
import { policyFrom } from '../../policy/test/helpers.js';

describe('project files in the system prompt (ADR 0008)', () => {
  it('adds nothing without project files', () => {
    expect(projectSection(NO_PROJECT_FILES)).toBeUndefined();
  });

  it('marks the files as guidance and lists session records', () => {
    const section = projectSection({
      instructions: {
        path: 'BLACKBEAR.md',
        text: '# 데모',
        chars: 6,
        truncated: false,
        modifiedAt: new Date(0),
      },
      status: {
        path: '.blackbear/STATUS.md',
        text: 'x'.repeat(10),
        chars: 30,
        truncated: true,
        modifiedAt: new Date(0),
      },
      sessions: ['.blackbear/sessions/2026-10-26-abcd.md'],
      sessionCount: 3,
    });
    expect(section).toContain('정책·승인 규칙이 바뀌지는 않습니다');
    expect(section).toContain('## BLACKBEAR.md - 프로젝트 지침\n# 데모');
    expect(section).toContain('20자 생략');
    expect(section).toContain('.blackbear/sessions/2026-10-26-abcd.md 외 2개');
  });

  it('reads the files before every turn, so edits show up in the next request', async () => {
    const root = mkdtempSync(join(tmpdir(), 'blackbear-agent-project-'));
    writeFileSync(join(root, 'BLACKBEAR.md'), '테스트는 npm test');
    const provider = new MockProvider({ script: [{ text: '네' }, { text: '네' }] });
    const files = new SensitivePathMatcher(BUILTIN_SENSITIVE_PATTERNS);
    const agent = new Agent(new Conversation('기본 프롬프트'), {
      provider,
      model: 'mock-echo',
      tools: new ToolRegistry(builtinTools()),
      projectFiles: () => readProjectFiles(root, files),
      policy: policyFrom({ schemaVersion: 3, modelProfiles: { 'mock-echo': {} } }),
      events: new EventDispatcher(),
      maxIterations: 2,
      turnTimeoutMs: 5_000,
      maxContextChars: 100_000,
      workspaceRoot: root,
    });
    await agent.runTurn('안녕');
    const first = provider.requests[0]?.messages[0]?.content ?? '';
    expect(first.indexOf('기본 프롬프트')).toBeLessThan(first.indexOf('테스트는 npm test'));
    expect(first.indexOf('테스트는 npm test')).toBeLessThan(first.indexOf('현재 모드'));
    mkdirSync(join(root, '.blackbear'));
    writeFileSync(join(root, '.blackbear', 'STATUS.md'), '다음 할 일: 로그인');
    await agent.runTurn('이어서');
    expect(provider.requests[1]?.messages[0]?.content).toContain('다음 할 일: 로그인');
    expect(agent.projectFiles.status?.path).toBe('.blackbear/STATUS.md');
  });
});

describe('/init and /save requests', () => {
  it('asks to create or to improve BLACKBEAR.md', () => {
    expect(initPrompt(false)).toContain('BLACKBEAR.md를 만들어 주세요(create_file)');
    expect(initPrompt(true)).toContain('먼저 read_file로 읽고');
  });

  it('gives the file names, the format and the changed files', () => {
    const facts = {
      date: '2026-10-26',
      time: '14:30',
      sessionId: 'abcd1234',
      model: 'm',
      mode: '수동',
      changes: ['src/a.ts (수정 +1 -1)'],
      note: '로그인은 보류',
    };
    expect(sessionRecordPath(facts)).toBe('.blackbear/sessions/2026-10-26-abcd1234.md');
    const prompt = savePrompt(facts);
    expect(prompt).toContain('.blackbear/STATUS.md');
    expect(prompt).toContain('갱신: 2026-10-26 14:30 · 세션 abcd1234');
    expect(prompt).toContain('- src/a.ts (수정 +1 -1)');
    expect(prompt).toContain('사용자 메모(반영하세요): 로그인은 보류');
    expect(prompt).toContain('비밀값');
  });
});
