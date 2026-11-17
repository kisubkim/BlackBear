// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

// The user settings file (config.json) as a form: LLM server connections
// and the common choices. Everything else stays as it is in the JSON.

import { MODE_LABEL, h } from './common.js';
import { fieldKit } from './form-kit.js';

const SERVERS = [
  ['vllm', 'vLLM'],
  ['ollama', 'Ollama'],
  ['llama.cpp', 'llama.cpp'],
  ['openai-compatible', '그 밖의 OpenAI 호환'],
];
const PROVIDER_KEYS = ['server', 'baseUrl', 'model', 'apiKeyEnv', 'toolCalling', 'contextTokens'];

/** Copies the chosen connection into `provider` (the one in use). */
function useConnection(config, name) {
  const c = config.connections?.[name];
  if (!c) return;
  config.provider = { ...(config.provider ?? {}) };
  for (const k of PROVIDER_KEYS) {
    if (c[k] === undefined) Reflect.deleteProperty(config.provider, k);
    else config.provider[k] = c[k];
  }
  config.provider.connection = name;
}

function connectionsEditor(target, changed) {
  const box = h('div');
  const render = () => {
    const config = target();
    // A provider without a saved connection becomes one, so the form shows it.
    if (
      config.provider?.baseUrl &&
      !Object.values(config.connections ?? {}).some((c) => c.baseUrl === config.provider.baseUrl)
    ) {
      config.connections = { ...(config.connections ?? {}) };
      const name = config.provider.connection ?? 'default';
      config.connections[name] = Object.fromEntries(
        PROVIDER_KEYS.filter((k) => config.provider[k] !== undefined).map((k) => [
          k,
          config.provider[k],
        ]),
      );
      config.provider.connection = name;
    }
    const entries = Object.entries(config.connections ?? {});
    const current =
      config.provider?.connection ??
      entries.find(([, c]) => c.baseUrl === config.provider?.baseUrl)?.[0];
    box.replaceChildren(
      ...entries.map(([name, c]) => {
        const update = (key, value) => {
          if (value === undefined || value === '') Reflect.deleteProperty(c, key);
          else c[key] = value;
          if (current === name) useConnection(config, name);
          changed();
        };
        const input = (key, attrs = {}) => {
          const e = h('input', { type: 'text', value: c[key] ?? '', ...attrs });
          e.addEventListener('change', () =>
            update(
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
        const server = h(
          'select',
          {},
          SERVERS.map(([v, l]) => h('option', { value: v }, l)),
        );
        server.value = c.server ?? 'openai-compatible';
        server.addEventListener('change', () => update('server', server.value));
        const tools = h('input', { type: 'checkbox', checked: Boolean(c.toolCalling) });
        tools.addEventListener('change', () => update('toolCalling', tools.checked));
        const def = h('input', {
          type: 'radio',
          name: 'default-connection',
          checked: current === name,
        });
        def.addEventListener('change', () => {
          useConnection(config, name);
          changed();
          render();
        });
        const nameInput = h('input', { type: 'text', value: name, size: 14 });
        nameInput.addEventListener('change', () => {
          const next = nameInput.value.trim();
          if (!/^[\p{L}\p{N}][\p{L}\p{N}._-]{0,39}$/u.test(next) || config.connections[next]) {
            nameInput.value = name;
            return;
          }
          config.connections = Object.fromEntries(
            Object.entries(config.connections).map(([k, v]) => [k === name ? next : k, v]),
          );
          if (config.provider?.connection === name) config.provider.connection = next;
          changed();
          render();
        });
        const remove = h('button', { type: 'button' }, '지우기');
        remove.addEventListener('click', () => {
          Reflect.deleteProperty(config.connections, name);
          if (config.provider?.connection === name) {
            for (const k of [...PROVIDER_KEYS, 'connection'])
              Reflect.deleteProperty(config.provider, k);
          }
          changed();
          render();
        });
        return h(
          'div',
          { class: 'conn' },
          h(
            'div',
            { class: 'row' },
            h('label', {}, def, ' 처음 쓸 서버'),
            h('span', { class: 'grow' }),
            remove,
          ),
          h(
            'div',
            { class: 'grid' },
            h('label', {}, '연결 이름', nameInput),
            h('label', {}, '종류', server),
            h(
              'label',
              {},
              '주소(…/v1)',
              input('baseUrl', { placeholder: 'http://10.0.0.5:8000/v1' }),
            ),
            h('label', {}, '모델 ID', input('model', { placeholder: '비우면 서버의 첫 모델' })),
            h('label', {}, 'API 키 환경 변수', input('apiKeyEnv', { placeholder: '필요할 때만' })),
            h('label', {}, 'context 토큰', input('contextTokens', { type: 'number', min: 512 })),
            h('label', {}, '도구 호출', h('span', {}, tools, ' 서버가 지원함')),
          ),
        );
      }),
      (() => {
        const add = h('button', { type: 'button' }, '+ 서버 연결 더하기');
        add.addEventListener('click', () => {
          config.connections = { ...(config.connections ?? {}) };
          let n = Object.keys(config.connections).length + 1;
          while (config.connections[`server${n}`]) n++;
          config.connections[`server${n}`] = { server: 'vllm', baseUrl: '' };
          changed();
          render();
        });
        return add;
      })(),
    );
  };
  render();
  return box;
}

export function renderConfigForm(container, target, changed) {
  const f = fieldKit(target, changed);
  container.replaceChildren(
    h('h3', {}, 'LLM 서버 연결'),
    h(
      'p',
      { class: 'muted' },
      '관리자 정책이 허용한 서버·모델만 쓸 수 있습니다. "처음 쓸 서버"가 흑곰을 켰을 때 연결하는 서버입니다.',
    ),
    connectionsEditor(target, changed),
    h('h3', {}, '진행'),
    f.select(
      'agent.mode',
      '시작 모드',
      Object.entries(MODE_LABEL),
      'manual',
      '관리자 정책이 허용하는 범위로 낮춰집니다',
    ),
    f.number(
      'agent.turnTimeoutMs',
      '요청 시간 제한(밀리초)',
      { min: 1000, max: 3600000, def: 1800000 },
      '기본 30분(1800000)',
    ),
    f.number('provider.timeoutMs', '서버 응답 대기(밀리초)', {
      min: 1000,
      max: 600000,
      def: 60000,
    }),
    h('h3', {}, '보관과 화면'),
    f.bool('session.enabled', '대화 저장', true),
    f.number(
      'session.retentionDays',
      '대화 보관(일)',
      { min: 1, max: 3650, def: 30 },
      '관리자 상한을 넘지 않습니다',
    ),
    f.select(
      'logging.level',
      '로그 수준',
      [
        ['debug', 'debug'],
        ['info', 'info'],
        ['warn', 'warn'],
        ['error', 'error'],
        ['silent', 'silent'],
      ],
      'info',
    ),
    f.bool('ui.mouse', '마우스 쓰기', true, '끄면 터미널의 기본 글자 선택'),
    f.bool('ui.markdown', '답변을 Markdown으로 표시', true),
  );
}
