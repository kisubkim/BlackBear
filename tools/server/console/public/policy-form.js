// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

// The admin policy as a form (docs/ADMIN_GUIDE.md §2). Sections without a
// form here (updates, telemetry, attachments...) stay as they are in the JSON.

import {
  APPROVAL_LABEL,
  CATEGORY_LABEL,
  ISOLATION_LABEL,
  MODE_LABEL,
  TOOL_LABEL,
  api,
  h,
} from './common.js';
import { fieldKit } from './form-kit.js';
import { mcpEditor } from './mcp-form.js';

const MODES = Object.keys(MODE_LABEL);
const modeOptions = MODES.map((m) => [m, MODE_LABEL[m]]);
const approvalOptions = Object.entries(APPROVAL_LABEL);
const SERVERS = [
  ['vllm', 'vLLM'],
  ['ollama', 'Ollama'],
  ['llama.cpp', 'llama.cpp'],
  ['openai-compatible', '그 밖의 OpenAI 호환'],
];
const PORTS = /^\d{1,5}$/;

/** Blackbear's own system prompt from the server's Blackbear, read-only (ADR 0030). */
let builtinText = null;
function builtinPromptBox() {
  const box = h('pre', { class: 'prompt' }, builtinText ?? '불러오는 중…');
  if (builtinText === null) {
    api('api/admin/prompt')
      .then((r) => {
        builtinText = r.builtin ?? '이 서버의 흑곰에서 읽지 못했습니다(흑곰 0.9.2 이상이 필요).';
        box.textContent = builtinText;
      })
      .catch(() => {
        box.textContent = '불러오지 못했습니다';
      });
  }
  return box;
}

export function renderPolicyForm(container, target, changed) {
  const f = fieldKit(target, changed);
  const section = (title, ...rows) => h('div', {}, h('h3', {}, title), ...rows);
  container.replaceChildren(
    section(
      'LLM 서버 (network.model)',
      f.custom(
        'network.model.allow',
        '허용할 서버',
        (v = []) =>
          v.map((r) => (r.description ? `${r.url} | ${r.description}` : r.url)).join('\n'),
        (ls) =>
          ls.map((l) => {
            const [url, ...rest] = l.split('|').map((x) => x.trim());
            const description = rest.join(' | ');
            return description ? { url, description } : { url };
          }),
        { placeholder: 'http://10.0.0.5:8000/v1 | 사내 vLLM' },
        '한 줄에 "주소 | 설명". 여기 없는 서버로는 흑곰이 연결하지 않습니다.',
      ),
      f.lines('network.model.deny', '막을 도메인', { placeholder: 'openai.com' }),
      f.bool('network.model.requireTls', 'https만 허용', false),
    ),
    section(
      '기본 LLM 서버 (defaults.provider)',
      h(
        'p',
        { class: 'muted' },
        '사용자 설정에 서버가 없거나 정책이 허용하지 않는 주소일 때 흑곰이 이 서버로 시작합니다. 주소는 위의 "허용할 서버" 안이어야 합니다.',
      ),
      f.select(
        'defaults.provider.server',
        '서버 종류',
        [['', '(기본 서버 없음)'], ...SERVERS],
        '',
        '"기본 서버 없음"이면 사용자가 /server add 로 고릅니다',
        { emptyRemoves: 'defaults' },
      ),
      f.text('defaults.provider.baseUrl', '주소', { placeholder: 'http://10.0.0.5:8000/v1' }),
      f.text(
        'defaults.provider.model',
        '모델',
        { placeholder: 'Qwen/Qwen2.5-Coder-32B-Instruct' },
        '모델 프로필(modelProfiles)에 있어야 합니다',
      ),
      f.bool('defaults.provider.toolCalling', '도구 호출(tool calling) 지원', false),
      f.number('defaults.provider.contextTokens', 'context 크기(토큰)', {
        min: 512,
        optional: true,
      }),
    ),
    section(
      '모델 (modelProfiles)',
      f.custom(
        'modelProfiles',
        '쓸 수 있는 모델',
        (v = {}) =>
          Object.entries(v)
            .map(([id, p]) =>
              [id, p?.maxMode ?? 'auto', p?.maxIterations ?? ''].join(' | ').replace(/ \| $/, ''),
            )
            .join('\n'),
        (ls, old = {}) => {
          const out = {};
          for (const l of ls) {
            const [id, mode, iter] = l.split('|').map((x) => x.trim());
            if (mode && !MODES.includes(mode))
              throw new Error(`모드는 ${MODES.join(', ')} 중 하나입니다: ${mode}`);
            const p = { ...(old[id] ?? {}) };
            if (mode) p.maxMode = mode;
            if (iter) p.maxIterations = Number(iter);
            else delete p.maxIterations;
            out[id] = p;
          }
          return out;
        },
        { placeholder: 'Qwen/Qwen2.5-Coder-32B-Instruct | auto-edit | 30' },
        '한 줄에 "모델 ID | 최대 모드 | 호출 한도". * 는 모든 모델. 여기 없는 모델은 쓸 수 없습니다. 모델별 도구 목록은 JSON에서.',
      ),
    ),
    section(
      '도구 (tools)',
      f.checks('tools.allowed', '쓸 수 있는 도구', Object.entries(TOOL_LABEL), []),
      f.bool('tools.askUser', '모델이 선택지로 묻기', true, 'ask_user: 대화 안에서만 동작'),
    ),
    section(
      '모드와 승인 (modes)',
      f.checks(
        'modes.allowed',
        '고를 수 있는 모드',
        modeOptions,
        MODES,
        'Plan은 항상 쓸 수 있습니다',
      ),
      ...Object.entries(CATEGORY_LABEL).map(([cat, label]) =>
        f.select(
          `modes.approval.${cat}`,
          `${label} 승인`,
          approvalOptions,
          'allow',
          cat === 'read' ? '"모드에 맡김"은 모드가 정함(자동 모드면 묻지 않음)' : null,
        ),
      ),
    ),
    section(
      '명령 실행 (execution)',
      f.select(
        'execution.shell',
        '명령 실행',
        [
          ['disabled', '끔'],
          ['enabled', '켬'],
        ],
        'disabled',
      ),
      f.checks(
        'execution.isolation',
        '실행 위치',
        Object.entries(ISOLATION_LABEL),
        ['wsl', 'linux'],
        '격리 없음(L0)을 넣으면 명령이 PC의 모든 파일·네트워크에 닿습니다',
      ),
      f.lines(
        'execution.sandbox.writable',
        '쓰기 허용 폴더',
        { placeholder: '.' },
        '작업 폴더 기준(. = 작업 폴더 전체)',
      ),
      f.bool('execution.sandbox.gitWritable', '.git 쓰기 허용', false),
      f.bool('execution.sandbox.showHome', '홈 폴더 보이기', false),
      f.lines('execution.sandbox.readable', 'AppContainer가 읽을 도구 폴더', {
        placeholder: 'C:\\Program Files\\nodejs',
      }),
    ),
    section(
      '명령의 네트워크 (network.tools)',
      f.select(
        'network.tools.mode',
        '네트워크',
        [
          ['deny-all', '모두 막음'],
          ['allowlist', '허용 목록만'],
        ],
        'deny-all',
        '격리(L2)에서만 적용됩니다',
      ),
      f.custom(
        'network.tools.allow',
        '허용 목록',
        (v = []) => v.map((r) => `${r.host}:${(r.ports ?? [443]).join(',')}`).join('\n'),
        (ls) =>
          ls.map((l) => {
            const [host, ports = '443'] = l.split(':');
            const list = ports.split(',').map((p) => p.trim());
            if (!host || list.some((p) => !PORTS.test(p)))
              throw new Error(`"호스트:포트,포트" 형식이 아닙니다: ${l}`);
            return { host: host.trim(), ports: list.map(Number) };
          }),
        { placeholder: 'registry.npmjs.org:443' },
        '한 줄에 "호스트:포트,포트"(포트를 빼면 443)',
      ),
      f.select(
        'network.tools.unlisted',
        '목록 밖 주소',
        [
          ['deny', '묻지 않고 막음'],
          ['ask', '물어보기'],
        ],
        'deny',
      ),
    ),
    section(
      '민감 파일 (files)',
      f.lines(
        'files.deny',
        '더 막을 파일',
        { placeholder: '**/*.sqlite' },
        '내장 목록(.env, 키 파일 등)은 항상 막힘',
      ),
    ),
    section(
      '웹 검색 (web)',
      f.select(
        'web.search.provider',
        '검색 서비스',
        [
          ['', '없음'],
          ['searxng', 'SearXNG'],
          ['brave', 'Brave'],
          ['google', 'Google'],
        ],
        '',
        '없음이면 웹 도구가 꺼집니다(SearXNG는 주소 필요)',
        { emptyRemoves: 'web.search' },
      ),
      f.text('web.search.url', '서비스 주소', { placeholder: 'http://127.0.0.1:18080' }),
      f.text('web.search.apiKeyEnv', 'API 키 환경 변수', { placeholder: 'BRAVE_API_KEY' }),
      f.bool('web.fetch.enabled', '웹 페이지 열기', true),
    ),
    section(
      '보관과 진행',
      f.bool('session.persistence', '대화 저장', true),
      f.number('session.maxRetentionDays', '대화 보관 상한(일)', { min: 1, max: 3650, def: 30 }),
      f.number('logging.maxRetentionDays', '로그 보관 상한(일)', { min: 1, max: 3650, def: 30 }),
      f.number(
        'agent.maxIterations',
        '요청당 모델 호출 한도',
        { min: 1, max: 200, optional: true },
        '비우면 한도 없이 반복·실패만 감지',
      ),
      f.bool('agent.askToContinue', '한도·막힘에서 계속할지 묻기', true),
    ),
    section(
      '시스템 프롬프트 (agent.systemPrompt)',
      h(
        'p',
        { class: 'muted' },
        '모델에는 흑곰 기본 프롬프트 다음에 회사 지침이 붙습니다(하위 에이전트·백그라운드 작업 포함). 모델에게 주는 안내일 뿐 강제력은 없으니, 꼭 막아야 할 것은 도구·승인·격리 설정으로 막으세요.',
      ),
      h('div', { class: 'field' }, h('label', {}, '흑곰 기본 (바꿀 수 없음)'), builtinPromptBox()),
      f.paragraph(
        'agent.systemPrompt',
        '회사 지침',
        { placeholder: '예) 답변은 한국어로 합니다. 고객 개인정보는 출력하지 않습니다.', rows: 8 },
        '최대 2만 자. 비우면 흑곰 기본만',
      ),
    ),
    section(
      '백그라운드 작업 (agent.tasks)',
      f.number(
        'agent.tasks.maxParallel',
        '동시에 도는 작업 수',
        { min: 0, max: 8, def: 2 },
        '/task add 로 맡긴 요청이 화면의 대화와 따로 진행됩니다. 0이면 끔',
      ),
    ),
    section(
      '하위 에이전트 (agent.subagents)',
      h(
        'p',
        { class: 'muted' },
        '도구 목록에서 "하위 에이전트에 맡기기"(delegate_tasks)를 켜야 씁니다. 하위 에이전트는 읽기·검색만 합니다.',
      ),
      f.number(
        'agent.subagents.maxParallel',
        '동시에 도는 수',
        { min: 1, max: 8, def: 3 },
        'LLM 서버가 동시 요청을 처리할 수 있는 만큼(Ollama는 OLLAMA_NUM_PARALLEL)',
      ),
      f.number('agent.subagents.maxTasks', '한 번에 맡길 작업 수', { min: 1, max: 16, def: 6 }),
      f.number(
        'agent.subagents.maxIterations',
        '작업당 모델 호출 한도',
        { min: 1, max: 200, def: 20 },
        '한도에 닿으면 묻지 않고 멈춤',
      ),
      f.text(
        'agent.subagents.model',
        '하위 에이전트 모델',
        { placeholder: '비우면 대화와 같은 모델' },
        '모델 프로필(modelProfiles)에 있어야 합니다',
      ),
    ),
    section('MCP 서버 (mcp.servers)', mcpEditor(target, changed)),
    h(
      'p',
      { class: 'muted' },
      '업데이트(updates: 적지 않으면 policy-signing.json의 미러로 자동 업데이트), 텔레메트리(telemetry), 첨부(attachments) 등은 오른쪽 JSON에서 고칩니다.',
    ),
  );
}
