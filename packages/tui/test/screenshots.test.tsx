// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

/**
 * Screenshots for the user guide (docs/USER_GUIDE.md), drawn from the real TUI
 * with the mock model: `npm run docs:screenshots`. Skipped in normal test runs.
 */

import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'vitest';
import { render } from 'ink';
import { Agent, Conversation, EventDispatcher } from '@blackbear/core';
import { MockProvider } from '@blackbear/providers';
import type { MockTurn } from '@blackbear/providers';
import type { LoadedSession, SessionSummary } from '@blackbear/session';
import { ToolRegistry, builtinTools } from '@blackbear/tools';
import { AlertCenter, App, ManualKeySource, PromptApprovals } from '@blackbear/tui';
import type { ActiveTurn, ModelPort, SessionPort } from '@blackbear/tui';
import { policyFrom } from '../../policy/test/helpers.js';
import { frameToSvg } from './ansi-svg.js';

const ESC = String.fromCharCode(27);
const ENTER = '\r';
const COLUMNS = 100;
const ROWS = 30;
const OUT = join(process.cwd(), 'docs', 'images');
const SGR = new RegExp(`${ESC}\\[[0-9;]*m`, 'g');
const MODEL = 'gemma4:12b';

class Screen extends EventEmitter {
  columns = COLUMNS;
  rows = ROWS;
  last = '';
  write = (frame: string): boolean => {
    this.last = frame;
    return true;
  };
}

function summary(id: string, title: string, minutesAgo: number, same = true): SessionSummary {
  const at = new Date(Date.UTC(2026, 9, 27, 9, 30) - minutesAgo * 60_000);
  return {
    id,
    title,
    createdAt: at,
    updatedAt: at,
    model: MODEL,
    mode: 'manual',
    messageCount: 6 + (minutesAgo % 30),
    cwdLabel: same ? 'shop-api' : 'admin-web',
    sameWorkspace: same,
    preview: `${title} 마무리`,
  };
}

const SESSIONS = [
  summary('3f2a9c1d7b44', '주문 API 페이지 처리 추가', 40),
  summary('a81c55e0d913', '결제 오류 로그 분석', 300),
  summary('c0ffee12ab34', '관리자 화면 표 정렬', 1500, false),
  summary('7d1e4f9a2c60', '테스트 실패 원인 찾기', 2900),
  summary('b5a7e2c8d001', 'README 정리', 4400, false),
];

function sessionPort(): SessionPort {
  let current: string | undefined;
  return {
    get currentId() {
      return current;
    },
    list: (all = false) => SESSIONS.filter((s) => all || s.sameWorkspace),
    resume: (id): LoadedSession => {
      const s = SESSIONS.find((x) => x.id.startsWith(id)) ?? SESSIONS[0];
      if (!s) throw new Error('no session');
      current = s.id;
      return { summary: s, messages: [{ role: 'user', content: s.title }] };
    },
    startNew: () => {
      current = undefined;
    },
    continueInNew: () => current,
  };
}

function project(): string {
  const root = mkdtempSync(join(tmpdir(), 'bb-shots-'));
  mkdirSync(join(root, 'src'));
  writeFileSync(
    join(root, 'src', 'orders.ts'),
    'export function listOrders(page: number) {\n  const size = 20;\n  return db.orders.find().skip(page * size).limit(size);\n}\n',
  );
  writeFileSync(join(root, 'package.json'), '{ "name": "shop-api" }\n');
  return root;
}

async function waitFor(check: () => boolean, ms = 4_000): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > ms) throw new Error('screenshot: timeout');
    await new Promise((r) => setTimeout(r, 20));
  }
}

interface Shot {
  keys: ManualKeySource;
  text: () => string;
  save: (name: string) => void;
  done: () => void;
}

function start(script: MockTurn[] = [], options: { web?: boolean } = {}): Shot {
  const root = project();
  const events = new EventDispatcher();
  const approvals = new PromptApprovals();
  const agent = new Agent(new Conversation(), {
    provider: new MockProvider({ script, chunkDelayMs: 0 }),
    model: MODEL,
    mode: 'manual',
    tools: new ToolRegistry(builtinTools()),
    policy: policyFrom({
      schemaVersion: 3,
      tools: {
        allowed: ['read_file', 'list_dir', 'glob_files', 'search_text', 'edit_file', 'create_file'],
      },
      modes: { approval: { write: 'ask' } },
      modelProfiles: { [MODEL]: { maxMode: 'auto' } },
    }),
    ...(options.web
      ? {
          web: {
            search: {
              provider: 'searxng' as const,
              url: 'http://127.0.0.1:18080',
              engines: ['google'],
              maxResults: 8,
              fallbacks: [],
            },
            fetch: { enabled: true, deny: [], maxBytes: 2_000_000 },
            urls: new Set<string>(),
            addressAllowed: () => false,
            ports: new Set(['']),
            timeoutMs: 100,
            env: {},
          },
        }
      : {}),
    approvals,
    events,
    maxIterations: 6,
    turnTimeoutMs: 10_000,
    maxContextChars: 120_000,
    contextTokens: 32_768,
    workspaceRoot: root,
  });
  const keys = new ManualKeySource();
  const screen = new Screen();
  const active: ActiveTurn = { controller: null };
  const models: ModelPort = {
    list: () => Promise.resolve([{ id: MODEL, allowed: true, current: true }]),
    select: () => Promise.resolve({ ok: true }),
  };
  const app = render(
    <App
      agent={agent}
      events={events}
      banner={{
        name: 'Blackbear',
        version: '0.2.0',
        tagline: '사내 로컬 LLM 코딩 에이전트',
        target: `${MODEL} · ollama @ http://127.0.0.1:11434/v1`,
        hint: '/ 명령 · /status 상태 · Alt+Enter 줄바꿈 · 휠/PgUp 스크롤',
      }}
      statusRows={() => [
        { label: '모델', value: MODEL },
        { label: '모드', value: '수동 · 읽기 자동, 쓰기·커밋·명령은 승인' },
        { label: '서버', value: 'ollama @ http://127.0.0.1:11434/v1' },
        { label: 'context', value: '약 3,120 / 32,768 토큰 (10%)' },
        {
          label: '도구',
          value: 'read_file, list_dir, glob_files, search_text, edit_file, create_file',
        },
        {
          label: '프로젝트 파일',
          value: 'BLACKBEAR.md (2,431자)\n.blackbear/STATUS.md (10/27 09:10 갱신)',
        },
        { label: '웹 검색', value: '꺼짐 - /search on · SearXNG http://127.0.0.1:18080' },
        {
          label: '성능',
          value:
            '턴 4회 · 평균 6.2초 · 첫 토큰까지 평균 0.8초\n생성 38.5토큰/초 · 토큰 입력 12,400 / 출력 1,630',
        },
        {
          label: '로그',
          value: 'C:\\Users\\me\\.blackbear\\logs\\blackbear-2026-10-27.log\n보존 30일',
        },
      ]}
      active={active}
      keys={keys}
      sessions={sessionPort()}
      models={models}
      approvals={approvals}
      alerts={new AlertCenter()}
      workspace="D:\work\shop-api"
      flushMs={5}
      clipboard={{
        read: () =>
          Promise.resolve({
            images: [{ mime: 'image/png', data: 'iVBORw0KGgo=' }],
            files: [{ path: 'C:\\logs\\payment-error.log', text: 'ERROR timeout\n'.repeat(80) }],
            notes: [],
          }),
      }}
    />,
    {
      stdout: screen as unknown as NodeJS.WriteStream,
      stdin: Object.assign(new EventEmitter(), {
        isTTY: true,
        setRawMode: () => undefined,
        setEncoding: () => undefined,
        resume: () => undefined,
        pause: () => undefined,
        ref: () => undefined,
        unref: () => undefined,
        read: () => null,
      }) as unknown as NodeJS.ReadStream,
      debug: true,
      exitOnCtrlC: false,
      patchConsole: false,
    },
  );
  return {
    keys,
    text: () => screen.last.replace(SGR, ''),
    save: (name) => {
      mkdirSync(OUT, { recursive: true });
      writeFileSync(join(OUT, `${name}.svg`), frameToSvg(screen.last, COLUMNS));
    },
    done: () => app.unmount(),
  };
}

describe.skipIf(!process.env['BB_SCREENSHOTS'])('user guide screenshots', () => {
  it('01 start screen', async () => {
    const s = start();
    await waitFor(() => s.text().includes('대기 중'));
    s.save('01-start');
    s.done();
  });

  it('02 command list', async () => {
    const s = start();
    s.keys.send('/');
    await waitFor(() => s.text().includes('Enter 실행'));
    s.save('02-commands');
    s.done();
  });

  it('03 conversation with tools', async () => {
    const s = start([
      {
        text: 'src 폴더를 살펴볼게요. ',
        toolCalls: [
          { name: 'list_dir', arguments: { path: 'src' } },
          { name: 'read_file', arguments: { path: 'src/orders.ts' } },
        ],
      },
      {
        text: [
          '## 주문 목록 페이지 처리',
          '',
          '`src/orders.ts`의 `listOrders(page)`가 페이지마다 **20개**씩 돌려줍니다.',
          '',
          '- `skip(page * size)`로 앞 페이지를 건너뜀',
          '- `limit(size)`로 개수를 제한',
          '',
          '페이지 크기를 인자로 받게 바꾸려면 말씀해 주세요.',
        ].join('\n'),
      },
    ]);
    s.keys.send('주문 목록이 어떻게 페이지 처리되는지 설명해줘');
    s.keys.send(ENTER);
    await waitFor(() => s.text().includes('말씀해 주세요') && s.text().includes('대기 중'));
    s.save('03-chat-tools');
    s.done();
  });

  it('04 approval with a diff', async () => {
    const s = start([
      {
        text: '페이지 크기를 인자로 받게 고칠게요. ',
        toolCalls: [
          {
            name: 'edit_file',
            arguments: {
              path: 'src/orders.ts',
              old_string: 'export function listOrders(page: number) {\n  const size = 20;',
              new_string: 'export function listOrders(page: number, size = 20) {',
            },
          },
        ],
      },
      { text: '고쳤습니다.' },
    ]);
    s.keys.send('페이지 크기를 인자로 받게 바꿔줘');
    s.keys.send(ENTER);
    await waitFor(() => s.text().includes('Esc 거부'));
    s.save('04-approval');
    s.done();
  });

  it('05 status table', async () => {
    const s = start();
    s.keys.send('/status');
    s.keys.send(ENTER);
    await waitFor(() => s.text().includes('성능'));
    s.save('05-status');
    s.done();
  });

  it('06 session list', async () => {
    const s = start();
    s.keys.send(String.fromCharCode(0x12)); // Ctrl+R
    await waitFor(() => s.text().includes('이어갈 세션'));
    s.save('06-sessions');
    s.done();
  });

  it('07 attachments', async () => {
    const s = start();
    s.keys.send('이 오류 원인 찾아줘 ');
    s.keys.send(`${ESC}v`);
    await waitFor(() => s.text().includes('[파일: C:\\logs\\payment-error.log]'));
    s.save('07-attach');
    s.done();
  });

  it('08 web search and modes', async () => {
    const s = start([], { web: true });
    s.keys.send('/search on');
    s.keys.send(ENTER);
    await waitFor(() => s.text().includes('🌐'));
    s.keys.send(`${ESC}[Z`); // Shift+Tab
    await waitFor(() => s.text().includes('모드: 편집 자동'));
    s.save('08-search-mode');
    s.done();
  });
});
