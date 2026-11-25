// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

// Admin page, "사용 현황" tab: totals of the telemetry the PCs sent to this
// console (ADR 0036). Only names, counts and times arrive; no questions or code.

import { h } from './common.js';

const n = (v) => Number(v ?? 0).toLocaleString('ko-KR');
const secs = (ms) =>
  ms === null || ms === undefined ? '-' : ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}초`;

const STATUS_LABEL = {
  completed: '완료',
  cancelled: '취소',
  error: '오류',
  max_iterations: '호출 한도',
  stuck: '진행 없음',
  timeout: '시간 초과',
};
const MODE_LABEL = {
  research: '자료 조사',
  plan: 'Plan',
  manual: '수동',
  'auto-edit': '편집 자동',
  auto: '자동',
};

function card(label, value, sub) {
  return h(
    'div',
    { class: 'card' },
    h('div', { class: 'label' }, label),
    h('div', { class: 'value' }, value),
    sub ? h('div', { class: 'sub' }, sub) : null,
  );
}

/** A bar whose width is set through the DOM (the page's policy allows no inline styles). */
function bar(value, max) {
  const inner = h('span', { class: 'usage-fill' });
  inner.style.width = `${max > 0 ? Math.max(value > 0 ? 2 : 0, (value / max) * 100) : 0}%`;
  return h('span', { class: 'usage-bar' }, inner);
}

function table(head, rows) {
  return h(
    'table',
    {},
    h(
      'thead',
      {},
      h(
        'tr',
        {},
        head.map(([text, num]) => h('th', num ? { class: 'num' } : {}, text)),
      ),
    ),
    h(
      'tbody',
      {},
      rows.map((cells) =>
        h(
          'tr',
          {},
          cells.map((c, i) => h('td', head[i]?.[1] ? { class: 'num' } : {}, c)),
        ),
      ),
    ),
  );
}

const empty = (text) => h('p', { class: 'muted' }, text);

/** Renders a summary (GET api/admin/usage) into `slot`. */
export function renderUsage(slot, u) {
  if (u.off) {
    slot.replaceChildren(empty('이 콘솔은 텔레메트리를 받지 않게 실행되었습니다(--no-otlp).'));
    return;
  }
  const t = u.totals;
  const maxDay = Math.max(0, ...u.perDay.map((d) => d.turns));
  const parts = [
    h(
      'p',
      { class: 'muted' },
      `${u.from} ~ ${u.to} · PC가 보낸 이름·개수·시간만 모읍니다(질문·코드 없음). PC를 구별하는 값은 오지 않아 PC 수는 셀 수 없습니다.${u.tokenRequired ? '' : ' 받을 때 토큰을 확인하지 않습니다(--otlp-token-env 권장).'}`,
    ),
    h(
      'div',
      { class: 'cards' },
      card('요청', n(t.turns), `오류 ${n(t.errors)}`),
      card('토큰(입력 · 출력)', `${n(t.tin)} · ${n(t.tout)}`),
      card('요청 시간', secs(t.medianMs), `가운데값 · 95%는 ${secs(t.p95Ms)} 안`),
      card('도구 호출', n(u.tools.reduce((s, x) => s + x.calls, 0))),
    ),
  ];
  if (t.turns === 0 && u.tools.length === 0 && u.audit.length === 0) {
    parts.push(
      empty(
        '아직 받은 것이 없습니다. 정책 telemetry.otlp.endpoint 에 이 콘솔 주소를 넣고 배포하면, PC가 1분마다 보냅니다.',
      ),
    );
    slot.replaceChildren(...parts);
    return;
  }
  parts.push(
    h('h3', {}, '날짜별'),
    table(
      [['날짜'], ['요청', true], [''], ['오류', true], ['입력 토큰', true], ['출력 토큰', true]],
      u.perDay.map((d) => [
        d.day,
        n(d.turns),
        bar(d.turns, maxDay),
        n(d.errors),
        n(d.tin),
        n(d.tout),
      ]),
    ),
    h('h3', {}, '모델'),
    u.models.length
      ? table(
          [['모델'], ['요청', true], ['입력 토큰', true], ['출력 토큰', true], ['평균 시간', true]],
          u.models.map((m) => [m.model, n(m.turns), n(m.tin), n(m.tout), secs(m.avgMs)]),
        )
      : empty('없음'),
    h('h3', {}, '도구'),
    u.tools.length
      ? table(
          [['도구'], ['호출', true], ['실패', true], ['정책 거부', true], ['평균 시간', true]],
          u.tools.map((x) => [x.name, n(x.calls), n(x.failed), n(x.denied), secs(x.avgMs)]),
        )
      : empty('없음'),
    h(
      'div',
      { class: 'split' },
      h(
        'div',
        {},
        h('h3', {}, '모드 · 결과'),
        table(
          [['구분'], ['요청', true]],
          [
            ...u.modes.map((m) => [`모드: ${MODE_LABEL[m.mode] ?? m.mode}`, n(m.n)]),
            ...u.statuses.map((s) => [`결과: ${STATUS_LABEL[s.status] ?? s.status}`, n(s.n)]),
            ...u.errorCodes.map((e) => [`오류 코드: ${e.code}`, n(e.n)]),
          ],
        ),
      ),
      h(
        'div',
        {},
        h('h3', {}, '흑곰 버전'),
        u.versions.length
          ? table(
              [['버전'], ['요청', true]],
              u.versions.map((v) => [v.version, n(v.n)]),
            )
          : empty('없음'),
        h('h3', {}, '감사 기록 (auditLogs)'),
        u.audit.length
          ? table(
              [['기록'], ['개수', true]],
              u.audit.map((a) => [a.event.replace(/^security\./, ''), n(a.n)]),
            )
          : empty('정책 telemetry.otlp.auditLogs 가 켜져 있으면 보입니다.'),
      ),
    ),
  );
  slot.replaceChildren(...parts);
}
