// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { describe, expect, it } from 'vitest';
import {
  checkEnvName,
  checkServerUrl,
  checkSettingValue,
  configRows,
  mcpRows,
  modelRows,
  policyDocument,
  skillPrompt,
  skillRows,
  usageDocument,
  wantsPersonalMode,
} from '../src/settings.js';

describe('server and model picker (ADR 0042)', () => {
  const servers = [
    { name: 'gpu', server: 'vllm', baseUrl: 'http://10.0.0.5:8000/v1', current: false },
    { name: 'local', server: 'ollama', baseUrl: 'http://127.0.0.1:11434/v1', current: true },
    {
      name: 'old',
      server: 'vllm',
      baseUrl: 'http://10.0.0.9:8000/v1',
      current: false,
      denied: '허용 목록에 없음',
    },
  ];
  it('groups models by server with the current one first, then the server actions', () => {
    const rows = modelRows(
      [
        { id: 'qwen-coder', allowed: true, connection: 'gpu' },
        { id: 'big', allowed: false, connection: 'gpu' },
        { id: 'gemma4:12b', allowed: true, connection: 'local', current: true },
      ],
      servers,
    );
    expect(rows.map((r) => r.label)).toEqual([
      'local · http://127.0.0.1:11434/v1',
      '$(check) gemma4:12b',
      'gpu · http://10.0.0.5:8000/v1',
      'qwen-coder',
      'big',
      '응답 없는 서버',
      '$(debug-disconnect) old',
      '서버',
      '$(add) 서버 추가…',
      '$(trash) 서버 지우기…',
    ]);
    expect(rows[4]).toMatchObject({
      description: '관리자 정책이 허용하지 않음',
      action: { kind: 'model', allowed: false },
    });
    expect(rows[6]?.description).toContain('정책이 막음');
    expect(rows[3]?.action).toEqual({
      kind: 'model',
      id: 'qwen-coder',
      connection: 'gpu',
      allowed: true,
    });
  });

  it('offers adding a server even with nothing to pick', () => {
    const rows = modelRows([], []);
    expect(rows.map((r) => r.action.kind)).toEqual(['separator', 'add']);
  });

  it('checks addresses and key variable names, and spots the personal mode hint', () => {
    expect(checkServerUrl('http://127.0.0.1:11434/v1')).toBeUndefined();
    expect(checkServerUrl('ftp://x')).toContain('http');
    expect(checkServerUrl('127.0.0.1:8000')).toBeDefined();
    expect(checkEnvName('')).toBeUndefined();
    expect(checkEnvName('VLLM_API_KEY')).toBeUndefined();
    expect(checkEnvName('sk-123 abc')).toContain('환경 변수');
    expect(
      wantsPersonalMode({
        data: { code: 'BB_POLICY_ENDPOINT_DENIED', hint: '… blackbear personal on …' },
      }),
    ).toBe(true);
    expect(wantsPersonalMode({ data: { code: 'BB_POLICY_ENDPOINT_DENIED' } })).toBe(false);
  });
});

describe('my settings and the policy (ADR 0042 stage 2)', () => {
  const entry = {
    key: 'iterations',
    label: '모델 호출 한도(한 요청)',
    mine: '12회',
    admin: '30회까지',
    effective: '12회',
    applies: '바로 적용',
    values: '1~30 | default',
    input: { value: '12' },
  };
  it('lists each setting with its value in effect, then the related views', () => {
    const rows = configRows([entry]);
    expect(rows.map((r) => r.action.kind)).toEqual([
      'separator',
      'setting',
      'separator',
      'servers',
      'skills',
      'mcp',
      'usage',
      'policy',
      'file',
    ]);
    expect(rows[1]).toMatchObject({
      description: '지금 12회',
      detail: '내 값: 12회 · 관리자: 30회까지 · 바로 적용',
    });
  });

  it('checks typed values and lays out the policy document', () => {
    expect(checkSettingValue('15')).toBeUndefined();
    expect(checkSettingValue('default')).toBeUndefined();
    expect(checkSettingValue('열다섯')).toContain('숫자');
    const doc = policyDocument({
      text: '모델 서버: http://10.0.0.5:8000/v1',
      adminRows: [{ label: '도구', value: 'read_file\nlist_dir' }],
      paths: { user: '/home/u/.blackbear/config.json', admin: '/etc/blackbear/policy.json' },
    });
    expect(doc).toContain(`도구 : read_file\n${' '.repeat(5)}list_dir`);
    expect(doc).toContain('관리자 정책 파일 : /etc/blackbear/policy.json');
    expect(doc).toContain('http://10.0.0.5:8000/v1');
  });
});

describe('skills, MCP servers and usage (ADR 0042 stage 3)', () => {
  it('lists skills by origin and offers getting skills from an address', () => {
    const rows = skillRows([
      { name: 'code-review', source: 'admin', description: '코드 리뷰' },
      { name: 'docs', source: 'user', description: '문서', url: 'https://x.test/docs.md' },
    ]);
    expect(rows.map((r) => r.label)).toEqual([
      '스킬 2개 (요청에 맞으면 모델이 스스로 읽음)',
      'code-review',
      'docs',
      '스킬 받기',
      '$(cloud-download) 주소에서 스킬 받기…',
      '$(sync) 주소에서 받은 스킬 모두 다시 받기',
    ]);
    expect(rows[1]?.description).toBe('회사');
    expect(rows[2]?.description).toBe('내 · 주소에서 받음');
    expect(skillRows([]).map((r) => r.action.kind)).toEqual(['separator', 'separator', 'add']);
    expect(skillPrompt('docs', '')).toContain('"docs" 스킬을 먼저 읽고');
    expect(skillPrompt('docs', 'README 정리')).toMatch(/README 정리$/);
  });

  it('shows MCP servers with their tools or why they failed', () => {
    const base = { url: 'https://mcp.test', category: 'read', description: null, resources: false };
    const rows = mcpRows([
      { ...base, name: 'jira', kind: 'http', tools: ['search', 'get'], prompts: true, error: null },
      { ...base, name: 'db', kind: 'stdio', tools: [], prompts: false, error: '연결 거부' },
    ]);
    expect(rows.map((r) => r.label)).toEqual([
      'MCP 서버 2개 (관리자 정책)',
      '$(pass) jira',
      '$(error) db',
      '$(refresh) 연결 안 된 서버 다시 연결',
    ]);
    expect(rows[1]?.description).toBe('HTTP · 도구 2개 · 프롬프트');
    expect(rows[2]?.description).toBe('연결 안 됨: 연결 거부');
    expect(mcpRows([])[0]?.label).toContain('mcp.servers');
  });

  it('lays out the usage document', () => {
    const doc = usageDocument({
      rows: [
        { label: '모델', value: 'gemma4:12b' },
        { label: 'context', value: '약 1,000 / 8,000 토큰\n오래된 메시지 2개 제외' },
      ],
      model: 'gemma4:12b',
      mode: 'manual',
      modes: [],
      exec: null,
      sessionId: null,
    });
    expect(doc).toContain(`모델${' '.repeat(5)} : gemma4:12b`);
    expect(doc).toContain(
      `context : 약 1,000 / 8,000 토큰\n${' '.repeat(10)}오래된 메시지 2개 제외`,
    );
  });
});
