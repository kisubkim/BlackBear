// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { CONNECTION_NAME } from '@blackbear/policy';
import type { ConfigPort, SandboxChange, SandboxPort, ServerPort } from './builtin-commands.js';
import type { FormField, FormSpec } from './form.js';

/**
 * The dialogs behind `/server add`, `/config` and `/sandbox`: the same
 * settings as the commands with arguments, entered one field at a time.
 * Every value is still checked where it is saved (admin policy first).
 */

const ENV_NAME = /^[A-Z_][A-Z0-9_]*$/;

/** `/server add`: address, name, model, API key variable and context window. */
export function serverAddForm(servers: ServerPort, afterAdd: () => void): FormSpec {
  return {
    title: '새 LLM 서버 등록',
    intro: [
      'OpenAI 호환 서버(vLLM, Ollama, llama.cpp)를 확인해 저장하고 전환합니다.',
      '주소와 모델은 관리자 정책이 허용한 것만 등록됩니다.',
    ],
    fields: [
      {
        key: 'url',
        label: '서버 주소',
        kind: 'text',
        value: '',
        required: true,
        placeholder: 'http://10.0.0.5:8000',
        help: '끝의 /v1은 붙이지 않아도 됩니다',
        validate: (v) =>
          /^https?:\/\/\S+$/i.test(v) ? null : 'http:// 또는 https://로 시작하는 주소를 넣으세요.',
      },
      {
        key: 'name',
        label: '연결 이름',
        kind: 'text',
        value: '',
        placeholder: '비우면 자동',
        help: '글자·숫자·.-_ 40자 이내, 공백 없음',
        validate: (v) =>
          CONNECTION_NAME.test(v) ? null : '연결 이름은 글자·숫자·.-_ 40자 이내(공백 없음)입니다.',
      },
      {
        key: 'model',
        label: '모델 ID',
        kind: 'text',
        value: '',
        placeholder: '비우면 자동으로 고름',
        help: '서버의 모델 중 하나. 나중에 /model 로도 바꿀 수 있음',
        validate: (v) => (/\s/.test(v) ? '모델 ID에는 공백이 없습니다.' : null),
      },
      {
        key: 'apiKeyEnv',
        label: 'API 키 환경 변수',
        kind: 'text',
        value: '',
        placeholder: '필요할 때만, 예: VLLM_API_KEY',
        help: '키 값이 아니라 키가 든 환경 변수의 이름',
        validate: (v) =>
          ENV_NAME.test(v)
            ? null
            : '대문자·숫자·_로 된 환경 변수 이름을 넣으세요(키 값은 넣지 않음).',
      },
      {
        key: 'context',
        label: 'context 토큰 수',
        kind: 'text',
        value: '',
        placeholder: '서버가 알려 주면 비움',
        help: 'Ollama: ollama ps의 CONTEXT, llama.cpp: -c 값',
        validate: (v) =>
          /^\d+$/.test(v) && Number(v) >= 512 ? null : '512 이상의 정수(토큰 수)를 넣으세요.',
      },
    ],
    submitLabel: '확인하고 저장',
    busyText: '서버 확인 중… (모델 목록, 도구 호출 지원 여부)',
    submit: async (v) => {
      const lines = await servers.add(v['url'] ?? '', {
        ...(v['name'] ? { name: v['name'] } : {}),
        ...(v['model'] ? { model: v['model'] } : {}),
        ...(v['apiKeyEnv'] ? { apiKeyEnv: v['apiKeyEnv'] } : {}),
        ...(v['context'] ? { contextTokens: Number(v['context']) } : {}),
      });
      afterAdd();
      return lines;
    },
  };
}

/** `/config`: the user's settings next to the admin limits; empty = back to the default. */
export function configForm(port: ConfigPort): FormSpec {
  const settings = port.settings();
  const fields: FormField[] = settings.map((s) => ({
    key: s.key,
    label: s.label,
    kind: s.input?.choices ? 'choice' : 'text',
    value: s.input?.value ?? '',
    ...(s.input?.choices ? { choices: s.input.choices } : {}),
    placeholder: '비우면 기본값',
    // Some values already say "지금 …" (the mode in use).
    help: `${s.effective.startsWith('지금') ? s.effective : `지금 ${s.effective}`} · 관리자 ${s.admin} · ${s.applies}`,
  }));
  return {
    title: '내 설정',
    intro: [
      '관리자 정책보다 넓게는 정할 수 없습니다. 바꾼 항목만 저장합니다.',
      `내 설정 파일: ${port.paths().user}`,
    ],
    fields,
    submitLabel: '저장',
    submit: (values, changed) => {
      if (changed.length === 0) return Promise.resolve(['바뀐 설정이 없습니다.']);
      const out: string[] = [];
      for (const key of changed) {
        const value = values[key] ?? '';
        try {
          out.push(port.set(key, value === '' ? 'default' : value));
        } catch (err) {
          const reason = err instanceof Error ? err.message : String(err);
          // Settings before this one are saved already; say so with the reason.
          return Promise.reject(
            new Error(out.length > 0 ? `${reason} (앞의 ${out.length}개는 저장됨)` : reason),
          );
        }
      }
      return Promise.resolve(out);
    },
  };
}

/** `/sandbox`: where commands run and what they may change, within the admin policy. */
export function sandboxForm(port: SandboxPort): FormSpec {
  const v = port.view();
  const toggle = (on: boolean): string => (on ? 'on' : 'off');
  return {
    title: '명령 실행 설정',
    intro: [
      `지금: ${v.label}${v.level ? ` (${v.level})` : ''}`,
      '관리자 정책보다 넓게는 정할 수 없습니다.',
    ],
    fields: [
      {
        key: 'isolation',
        label: '실행 위치',
        kind: 'choice',
        value: v.isolation ?? '',
        choices: v.choices.map((c) => ({ value: c.id, label: `${c.label} (${c.level})` })),
        help:
          v.choices.length > 1
            ? '←→ 또는 Space로 고름 · L0 = 격리 없음(이 PC의 권한 그대로)'
            : '관리자 정책(execution.isolation)이 이것만 허용합니다. WSL·AppContainer는 관리자가 그 목록에 넣어야 고를 수 있습니다. L0 = 격리 없음',
      },
      {
        key: 'writable',
        label: '쓰기 허용 폴더',
        kind: 'text',
        value: v.writable.join(' '),
        required: true,
        placeholder: '.',
        help: '작업 폴더 기준, 공백으로 구분 (. = 작업 폴더 전체)',
      },
      {
        key: 'gitWritable',
        label: '.git 쓰기',
        kind: 'toggle',
        value: toggle(v.gitWritable),
        help: '끄면 .git은 읽기 전용(훅·설정을 심을 수 없음)',
      },
      {
        key: 'showHome',
        label: '홈 폴더 보이기',
        kind: 'toggle',
        value: toggle(v.showHome),
        help: 'WSL·Linux 격리에서 홈 폴더를 읽기 전용으로 보여 줌',
      },
      {
        key: 'network',
        label: '허용 목록 네트워크',
        kind: 'toggle',
        value: toggle(v.network === 'allowlist'),
        help: '끄면 명령의 네트워크를 모두 막음',
      },
    ],
    submitLabel: '저장',
    submit: (values, changed) => {
      if (changed.length === 0) return Promise.resolve(['바뀐 설정이 없습니다.']);
      const change: SandboxChange = {};
      if (changed.includes('isolation') && values['isolation']) {
        change.isolation = values['isolation'] as NonNullable<SandboxChange['isolation']>;
      }
      if (changed.includes('writable')) {
        change.writable = (values['writable'] ?? '').split(/\s+/).filter((w) => w !== '');
      }
      if (changed.includes('gitWritable')) change.gitWritable = values['gitWritable'] === 'on';
      if (changed.includes('showHome')) change.showHome = values['showHome'] === 'on';
      if (changed.includes('network')) {
        change.network = values['network'] === 'on' ? 'allowlist' : 'deny-all';
      }
      const notes = port.set(change);
      const now = port.view();
      return Promise.resolve([
        `명령 실행: ${now.label}${now.level ? ` (${now.level})` : ''} · 쓰기 ${now.writable.join(', ') || '(없음)'} · .git ${now.gitWritable ? '쓰기' : '읽기 전용'} · 홈 ${now.showHome ? '보임' : '숨김'} · 네트워크 ${now.network === 'deny-all' ? '차단' : '허용 목록'}`,
        ...notes,
      ]);
    },
  };
}
