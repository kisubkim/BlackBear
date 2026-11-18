// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

// Shared helpers of the console pages. Text from the server is always set
// with textContent, never as HTML.

/** JSON request to the console; throws with the server's message. */
export async function api(path, { method = 'GET', body } = {}) {
  const init = { method, credentials: 'same-origin', headers: {} };
  if (body !== undefined) {
    init.headers = { 'content-type': 'application/json', 'x-bb-console': '1' };
    init.body = JSON.stringify(body);
  }
  const res = await fetch(path, init);
  let data;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (!res.ok) {
    const error = new Error(data?.error ?? `HTTP ${res.status}`);
    error.status = res.status;
    throw error;
  }
  return data;
}

/** Element builder: h('td', { class: 'num' }, 'text', child). */
export function h(tag, attrs = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k === 'text') e.textContent = v;
    else if (k.startsWith('on') && typeof v === 'function') e.addEventListener(k.slice(2), v);
    else if (k === 'value') e.value = v;
    else if (k === 'checked') e.checked = Boolean(v);
    else e.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    e.append(c instanceof Node ? c : String(c));
  }
  return e;
}

export function bytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export const when = (iso) => (iso ? new Date(iso).toLocaleString('ko-KR') : '-');
export const day = (iso) => (iso ? iso.slice(0, 10) : '-');

/** A command with a copy button. */
export function commandLine(text) {
  const button = h('button', { type: 'button' }, '복사');
  button.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(text);
      button.textContent = '복사됨';
    } catch {
      button.textContent = '복사 안 됨(선택해서 복사)';
    }
    setTimeout(() => (button.textContent = '복사'), 1500);
  });
  return h('div', { class: 'cmd' }, h('code', {}, text), button);
}

/** Saves text as a file in the browser. */
export function download(name, text) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const a = h('a', { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function notice(kind, ...lines) {
  return h(
    'div',
    { class: `notice ${kind}` },
    ...lines.flatMap((l, i) => (i ? [h('br'), l] : [l])),
  );
}

export const MODE_LABEL = {
  research: '자료 조사',
  plan: 'Plan',
  manual: '수동',
  'auto-edit': '편집 자동',
  auto: '자동',
};
export const APPROVAL_LABEL = { allow: '모드에 맡김', ask: '항상 묻기', deny: '금지' };
export const CATEGORY_LABEL = {
  read: '읽기',
  write: '쓰기',
  commit: '커밋',
  execute: '명령 실행',
  network: '웹',
};
export const ISOLATION_LABEL = {
  wsl: 'WSL 격리 (L2)',
  linux: 'Linux 격리 (L2)',
  appcontainer: 'AppContainer 격리 (L2)',
  none: '격리 없음 (L0)',
};
export const TOOL_LABEL = {
  current_time: '현재 시각',
  read_file: '파일 읽기',
  list_dir: '폴더 보기',
  glob_files: '파일 찾기',
  search_text: '내용 검색',
  git_status: 'git status',
  git_diff: 'git diff',
  git_log: 'git log',
  edit_file: '파일 고치기',
  create_file: '파일 만들기',
  git_commit: 'git commit',
  run_command: '명령 실행',
  web_search: '웹 검색',
  web_fetch: '웹 페이지 열기',
  delegate_tasks: '하위 에이전트에 맡기기',
};

/** Header links: who is signed in. */
export async function headerUser(slot) {
  try {
    const me = await api('api/me');
    slot.replaceChildren(
      me.user
        ? h('span', {}, h('a', { href: 'admin' }, '관리 화면'), ` · ${me.user}`)
        : h('a', { href: 'login' }, '관리자 로그인'),
    );
    return me;
  } catch {
    return null;
  }
}
