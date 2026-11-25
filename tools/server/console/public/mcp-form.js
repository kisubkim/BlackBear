// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

// Policy form, MCP servers (mcp.servers, ADR 0035, 0037): HTTP servers and
// local programs (stdio) with their file hashes. Keys the form does not know
// are left as they are in the JSON.

import { h } from './common.js';

const CATEGORIES = [
  ['execute', '명령 실행과 같게(기본, 모르는 서버)'],
  ['read', '읽기만'],
  ['write', '파일 쓰기와 같게'],
  ['network', '웹과 같게(수동 모드에서도 안 물음)'],
];
const NAME = /^[a-z0-9][a-z0-9-]{0,23}$/;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

const lines = (text) =>
  text
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l !== '');

/** "A=b" lines ↔ { A: "b" }; a bad line marks the box invalid. */
function pairs(text, valueOk) {
  const out = {};
  for (const l of lines(text)) {
    const i = l.indexOf('=');
    const k = l.slice(0, i).trim();
    const v = l.slice(i + 1).trim();
    if (i < 1 || !ENV_NAME.test(k) || !valueOk(v))
      throw new Error(`"이름=값" 형식이 아닙니다: ${l}`);
    out[k] = v;
  }
  return out;
}

/** "path | sha256" lines ↔ [{ path, sha256 }]. */
function fileLines(text) {
  return lines(text).map((l) => {
    const [path, sha256] = l.split('|').map((x) => x.trim());
    if (!path || !/^[0-9a-fA-F]{64}$/.test(sha256 ?? '')) {
      throw new Error(`"경로 | SHA-256" 형식이 아닙니다: ${l}`);
    }
    return { path, sha256 };
  });
}

export function mcpEditor(target, changed) {
  const box = h('div');
  const servers = () => {
    const p = target();
    p.mcp = p.mcp && typeof p.mcp === 'object' ? p.mcp : {};
    p.mcp.servers = p.mcp.servers && typeof p.mcp.servers === 'object' ? p.mcp.servers : {};
    return p.mcp.servers;
  };
  const tidy = () => {
    const p = target();
    if (p.mcp && Object.keys(p.mcp.servers ?? {}).length === 0) Reflect.deleteProperty(p, 'mcp');
  };

  const render = () => {
    const all = servers();
    const rows = Object.entries(all).map(([name, s]) => {
      const set = (key, value) => {
        if (value === undefined || value === '' || (Array.isArray(value) && value.length === 0)) {
          Reflect.deleteProperty(s, key);
        } else s[key] = value;
        changed();
      };
      const text = (key, attrs = {}) => {
        const e = h('input', { type: 'text', value: s[key] ?? '', ...attrs });
        e.addEventListener('change', () =>
          set(
            key,
            attrs.type === 'number'
              ? e.value === ''
                ? undefined
                : Number(e.value)
              : e.value.trim(),
          ),
        );
        return e;
      };
      const area = (value, onChange, placeholder, rowsCount = 3) => {
        const e = h('textarea', { rows: rowsCount, placeholder }, value);
        e.addEventListener('change', () => {
          try {
            onChange(e.value);
            e.setCustomValidity('');
          } catch (error) {
            e.setCustomValidity(error.message);
            e.reportValidity();
          }
        });
        return e;
      };
      const stdio = s.command !== undefined;

      const kind = h(
        'select',
        {},
        h('option', { value: 'http' }, 'HTTP 서버(주소)'),
        h('option', { value: 'stdio' }, '이 PC의 프로그램(stdio, 격리 없음)'),
      );
      kind.value = stdio ? 'stdio' : 'http';
      kind.addEventListener('change', () => {
        for (const k of ['url', 'apiKeyEnv', 'command', 'args', 'cwd', 'files', 'env', 'envFrom']) {
          Reflect.deleteProperty(s, k);
        }
        if (kind.value === 'stdio') s.command = '';
        else s.url = '';
        changed();
        render();
      });

      const category = h(
        'select',
        {},
        CATEGORIES.map(([v, l]) => h('option', { value: v }, l)),
      );
      category.value = s.category ?? 'execute';
      category.addEventListener('change', () =>
        set('category', category.value === 'execute' ? undefined : category.value),
      );

      const nameInput = h('input', { type: 'text', value: name, size: 16 });
      nameInput.addEventListener('change', () => {
        const next = nameInput.value.trim();
        if (!NAME.test(next) || (next !== name && all[next])) {
          nameInput.setCustomValidity('영문 소문자·숫자·- 24자 이내, 겹치지 않게');
          nameInput.reportValidity();
          return;
        }
        nameInput.setCustomValidity('');
        target().mcp.servers = Object.fromEntries(
          Object.entries(all).map(([k, v]) => [k === name ? next : k, v]),
        );
        changed();
        render();
      });

      const remove = h('button', { type: 'button' }, '지우기');
      remove.addEventListener('click', () => {
        Reflect.deleteProperty(all, name);
        tidy();
        changed();
        render();
      });

      const platforms = ['win32', 'linux'].map((p) => {
        const b = h('input', { type: 'checkbox', checked: (s.platforms ?? []).includes(p) });
        b.addEventListener('change', () => {
          const now = new Set(s.platforms ?? []);
          if (b.checked) now.add(p);
          else now.delete(p);
          set('platforms', [...now]);
        });
        return h('label', {}, b, p === 'win32' ? ' Windows' : ' Linux');
      });

      const transport = stdio
        ? [
            h(
              'label',
              {},
              '실행 파일(절대 경로, .cmd·.bat 안 됨)',
              text('command', { placeholder: 'C:\\Program Files\\nodejs\\node.exe' }),
            ),
            h(
              'label',
              {},
              '인자(한 줄에 하나)',
              area(
                (s.args ?? []).join('\n'),
                (v) => set('args', lines(v)),
                'C:\\mcp\\jira\\server.js',
              ),
            ),
            h('label', {}, '작업 폴더(비우면 실행 파일 폴더)', text('cwd')),
            h(
              'label',
              {},
              '파일 해시: "경로 | SHA-256" (실행 파일 포함, blackbear mcp hash <파일>)',
              area(
                (s.files ?? []).map((f) => `${f.path} | ${f.sha256}`).join('\n'),
                (v) => set('files', fileLines(v)),
                'C:\\Program Files\\nodejs\\node.exe | 3f5a…(64자)',
                4,
              ),
            ),
            h(
              'label',
              {},
              '환경 변수 값: "이름=값" (비밀 아닌 것만)',
              area(
                Object.entries(s.env ?? {})
                  .map(([k, v]) => `${k}=${v}`)
                  .join('\n'),
                (v) =>
                  set(
                    'env',
                    Object.keys(pairs(v, () => true)).length ? pairs(v, () => true) : undefined,
                  ),
                'JIRA_URL=https://jira.corp.local',
              ),
            ),
            h(
              'label',
              {},
              'PC의 환경 변수에서: "넘길 이름=PC 변수 이름" (토큰)',
              area(
                Object.entries(s.envFrom ?? {})
                  .map(([k, v]) => `${k}=${v}`)
                  .join('\n'),
                (v) => {
                  const out = pairs(v, (x) => ENV_NAME.test(x));
                  set('envFrom', Object.keys(out).length ? out : undefined);
                },
                'JIRA_TOKEN=JIRA_TOKEN',
              ),
            ),
            h(
              'div',
              { class: 'checks' },
              h('span', {}, '이 시스템에서만(비우면 모두): '),
              platforms,
            ),
          ]
        : [
            h('label', {}, '주소', text('url', { placeholder: 'https://mcp.corp.local/jira/mcp' })),
            h(
              'label',
              {},
              '토큰 환경 변수(PC)',
              text('apiKeyEnv', { placeholder: 'JIRA_MCP_TOKEN' }),
            ),
          ];

      return h(
        'div',
        { class: 'conn' },
        h('div', { class: 'row' }, h('strong', {}, name), h('span', { class: 'grow' }), remove),
        h(
          'div',
          { class: 'grid' },
          h('label', {}, '서버 이름(도구 이름 앞부분)', nameInput),
          h('label', {}, '방식', kind),
          h('label', {}, '승인 범주(모드대로)', category),
          h('label', {}, '설명', text('description', { placeholder: '/mcp 에 보임' })),
          ...transport,
          h(
            'label',
            {},
            '쓸 도구(한 줄에 하나, 비우면 서버가 주는 것 전부)',
            area((s.tools ?? []).join('\n'), (v) => set('tools', lines(v)), 'search_issues'),
          ),
          h(
            'label',
            {},
            '시간 제한(ms)',
            text('timeoutMs', { type: 'number', min: 1000, max: 300000, placeholder: '60000' }),
          ),
        ),
      );
    });
    const add = h('button', { type: 'button' }, 'MCP 서버 더하기');
    add.addEventListener('click', () => {
      const all2 = servers();
      let n = 1;
      while (all2[`server-${n}`]) n += 1;
      all2[`server-${n}`] = { url: '' };
      changed();
      render();
    });
    box.replaceChildren(
      ...rows,
      h('div', { class: 'row' }, add),
      h(
        'div',
        { class: 'help' },
        'HTTP 서버는 주소만, 이 PC의 프로그램(stdio)은 실행 파일과 그 파일들의 SHA-256이 필요합니다. 해시가 다르면 PC에서 서버를 시작하지 않습니다(docs/MCP.md).',
      ),
    );
  };
  render();
  return box;
}
