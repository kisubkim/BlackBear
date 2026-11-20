// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

// Public page: what the server serves and how it is used.

import {
  APPROVAL_LABEL,
  CATEGORY_LABEL,
  ISOLATION_LABEL,
  MODE_LABEL,
  TOOL_LABEL,
  api,
  bytes,
  commandLine,
  day,
  h,
  headerUser,
  notice,
  when,
} from './common.js';

const $ = (id) => document.getElementById(id);

function card(label, value, sub, tone) {
  return h(
    'div',
    { class: 'card' },
    h('div', { class: 'label' }, label),
    h('div', { class: `value ${tone ?? ''}` }, value),
    sub ? h('div', { class: 'sub' }, sub) : null,
  );
}

function renderCards(s) {
  const p = s.policy;
  const st = s.stats;
  const totalDownloads = st ? Object.values(st.downloads).reduce((a, b) => a + b, 0) : null;
  const expiry =
    p.present && p.valid
      ? card(
          '정책',
          `버전 ${p.version}`,
          `만료 ${day(p.expiresAt)} (${p.daysLeft}일 남음)`,
          p.daysLeft < 14 ? 'warn' : '',
        )
      : card(
          '정책',
          p.present ? '읽을 수 없음' : '없음',
          p.present ? p.error : '정책 서버에 아직 정책이 없습니다',
          'bad',
        );
  $('cards').replaceChildren(
    card(
      '최신 버전',
      s.mirror.latest ?? '-',
      s.mirror.present ? `파일 ${s.mirror.files.length}개` : '미러 폴더 없음',
    ),
    expiry,
    card(
      '정책을 받은 PC',
      st ? `${st.policy.clients24h}` : '-',
      st ? `24시간 · 7일 ${st.policy.clients7d}대` : '접속 기록 없음',
    ),
    card(
      '설치 파일 내려받기',
      st ? `${totalDownloads}` : '-',
      st
        ? `최근 ${st.days}일 · 한 줄 설치 ${st.installs['get.ps1'] + st.installs['get.sh']}회`
        : '접속 기록 없음',
    ),
  );
}

function renderAlerts(s) {
  const out = [];
  const p = s.policy;
  if (p.present && p.valid && p.daysLeft < 14) {
    out.push(
      notice(
        'warn',
        `정책이 ${p.daysLeft}일 뒤 만료됩니다. 만료되면 PC가 정책을 거부합니다. 다시 서명해 올리세요.`,
      ),
    );
  }
  if (p.present && p.verified === false) {
    out.push(notice('bad', '정책 서버의 정책이 함께 올라간 공개 키로 확인되지 않습니다.'));
  }
  if (!s.publicUrl)
    out.push(
      notice(
        'warn',
        '콘솔에 공개 주소(--public-url)가 없어 설치 명령과 내려받기 링크를 만들 수 없습니다.',
      ),
    );
  $('alerts').replaceChildren(...out);
}

function renderInstall(s) {
  const base = s.publicUrl;
  if (!base || !s.mirror.present) {
    $('install').replaceChildren(h('p', { class: 'muted' }, '미러가 없거나 공개 주소를 모릅니다.'));
    return;
  }
  const mirror = `${base}/mirror`;
  $('install').replaceChildren(
    h('div', { class: 'muted' }, 'Windows (PowerShell, 사용자 단위 설치)'),
    commandLine(`irm ${mirror}/get.ps1 | iex`),
    h('div', { class: 'muted' }, 'Linux'),
    commandLine(`curl -fsSL ${mirror}/get.sh | sh`),
    h(
      'p',
      { class: 'muted' },
      s.mirror.installsPolicy
        ? `한 줄 설치가 회사 정책(${s.mirror.installsPolicy}/)도 함께 설치합니다(관리자 승인).`
        : '한 줄 설치는 정책을 설치하지 않습니다.',
      s.mirror.signedReleaseList ? ' 서명된 릴리스 목록(release.json)이 있습니다.' : '',
    ),
  );
}

const tags = (items, label = (x) => x) =>
  items.length
    ? items.map((x) => h('span', { class: 'tag' }, label(x)))
    : h('span', { class: 'muted' }, '없음');

function renderPolicy(s) {
  const p = s.policy;
  if (!p.present) {
    $('policy').replaceChildren(
      h(
        'p',
        { class: 'muted' },
        '정책 서버에 정책이 없습니다. 관리 화면이나 prepare-policy 로 만들어 올리세요.',
      ),
    );
    return;
  }
  if (!p.valid) {
    $('policy').replaceChildren(notice('bad', `정책 파일을 읽을 수 없습니다: ${p.error}`));
    return;
  }
  const m = p.summary;
  const rows = [
    ['정책 버전', `${p.version} · 키 ${p.kid}`],
    ['발급 · 만료', `${when(p.issuedAt)} · ${when(p.expiresAt)}`],
    [
      '서명 확인',
      p.verified === null
        ? h('span', { class: 'muted' }, '공개 키 파일 없음')
        : p.verified
          ? h('span', { class: 'ok' }, '공개 키와 일치')
          : h('span', { class: 'bad' }, '일치하지 않음'),
    ],
    [
      'PC가 확인하는 주소',
      p.signing?.remoteUrl
        ? h('code', {}, p.signing.remoteUrl)
        : h('span', { class: 'warn' }, '공개 키 파일에 remote.url 없음'),
    ],
    ['확인 간격', p.signing?.refreshMinutes ? `${p.signing.refreshMinutes}분` : '-'],
    [
      'LLM 서버',
      m.models.length
        ? m.models.map((r) =>
            h('div', {}, h('code', {}, r.url), r.description ? ` ${r.description}` : ''),
          )
        : h('span', { class: 'muted' }, '없음(모두 거부)'),
    ],
    [
      '모델',
      tags(
        m.profiles,
        (x) => `${x.id === '*' ? '모든 모델' : x.id} · 최대 ${MODE_LABEL[x.maxMode] ?? x.maxMode}`,
      ),
    ],
    ['쓸 수 있는 모드', tags(m.modes, (x) => MODE_LABEL[x] ?? x)],
    [
      '승인',
      tags(
        Object.entries(m.approval),
        ([k, v]) => `${CATEGORY_LABEL[k] ?? k}: ${APPROVAL_LABEL[v] ?? v}`,
      ),
    ],
    ['도구', tags(m.tools, (x) => TOOL_LABEL[x] ?? x)],
    [
      '명령 실행',
      m.execution.shell === 'enabled'
        ? h(
            'span',
            {},
            '켜짐 · ',
            ...m.execution.isolation.map((i) =>
              h('span', { class: i === 'none' ? 'tag bad' : 'tag' }, ISOLATION_LABEL[i] ?? i),
            ),
          )
        : '꺼짐',
    ],
    ['명령의 네트워크', m.toolNetwork === 'allowlist' ? '허용 목록만' : '모두 막음'],
    ['웹 검색', m.webSearch ?? '없음'],
    ['대화 보관', m.session.persistence ? `최대 ${m.session.maxRetentionDays}일` : '저장 안 함'],
    [
      '흑곰 업데이트',
      { off: '꺼짐', notify: '새 버전 알림', auto: '자동 설치' }[m.updates] ?? m.updates,
    ],
    ['텔레메트리', m.telemetry ? '수집기로 보냄' : '보내지 않음'],
  ];
  $('policy').replaceChildren(
    h(
      'table',
      { class: 'kv' },
      h(
        'tbody',
        {},
        rows.map(([k, v]) => h('tr', {}, h('th', {}, k), h('td', {}, v))),
      ),
    ),
    s.publicUrl
      ? h(
          'p',
          { class: 'muted' },
          '원본: ',
          h('a', { href: `${s.publicUrl}/policy/policy.json` }, 'policy.json'),
          ' (서명된 파일, 내용은 payload 안)',
        )
      : null,
  );
}

/** Bars per day for downloads, one-line installs and policy fetches. */
function chart(daily) {
  const W = 760;
  const H = 170;
  const pad = { l: 34, b: 22, t: 8 };
  const max = Math.max(1, ...daily.map((d) => Math.max(d.downloads, d.installs, d.policy)));
  const slot = (W - pad.l) / daily.length;
  const bar = Math.max(2, slot / 4);
  const y = (v) => H - pad.b - (v / max) * (H - pad.b - pad.t);
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.setAttribute('class', 'chart');
  svg.setAttribute('width', '100%');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', '일별 사용량');
  const add = (tag, attrs, text) => {
    const e = document.createElementNS(ns, tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
    if (text !== undefined) e.textContent = text;
    svg.append(e);
    return e;
  };
  add('text', { x: 0, y: pad.t + 8 }, String(max));
  add('text', { x: 0, y: H - pad.b }, '0');
  daily.forEach((d, i) => {
    const x0 = pad.l + i * slot + slot / 2 - (bar * 3) / 2;
    [
      [d.downloads, 'b1'],
      [d.installs, 'b2'],
      [d.policy, 'b3'],
    ].forEach(([v, cls], j) => {
      const r = add('rect', {
        x: x0 + j * bar,
        y: y(v),
        width: bar - 1,
        height: H - pad.b - y(v),
        class: cls,
      });
      const t = document.createElementNS(ns, 'title');
      t.textContent = `${d.date}: ${['내려받기', '한 줄 설치', '정책 받기'][j]} ${v}`;
      r.append(t);
    });
    if (i % Math.ceil(daily.length / 7) === 0)
      add('text', { x: pad.l + i * slot + 2, y: H - 6 }, d.date.slice(5));
  });
  return svg;
}

function renderStats(s) {
  const st = s.stats;
  if (!st) {
    $('stats').replaceChildren(
      h(
        'p',
        { class: 'muted' },
        '접속 기록을 지정하지 않아 통계가 없습니다(콘솔 실행 옵션 --log, settings 의 BB_LOG).',
      ),
    );
    return;
  }
  const files = Object.entries(st.downloads).sort((a, b) => b[1] - a[1]);
  $('stats').replaceChildren(
    h(
      'p',
      { class: 'muted' },
      `최근 ${st.days}일 · 접속 기록 ${st.logs}개${st.missingLogs ? ` (없는 파일 ${st.missingLogs}개)` : ''}${st.firstRecord ? ` · 가장 오래된 기록 ${day(st.firstRecord)}` : ''}`,
    ),
    h(
      'div',
      { class: 'legend' },
      h('span', {}, h('i', { class: 'b1' }), '설치 파일 내려받기'),
      h('span', {}, h('i', { class: 'b2' }), '한 줄 설치'),
      h('span', {}, h('i', { class: 'b3' }), '정책 받기'),
    ),
    chart(st.daily),
    h(
      'table',
      {},
      h(
        'tbody',
        {},
        h(
          'tr',
          {},
          h('th', {}, '한 줄 설치 (Windows · Linux)'),
          h('td', { class: 'num' }, `${st.installs['get.ps1']} · ${st.installs['get.sh']}`),
        ),
        h(
          'tr',
          {},
          h('th', {}, '새 버전 확인 (latest.txt, release.json)'),
          h('td', { class: 'num' }, String(st.updateChecks)),
        ),
        h(
          'tr',
          {},
          h('th', {}, '정책 받기 · 받은 PC(7일)'),
          h('td', { class: 'num' }, `${st.policy.fetches} · ${st.policy.clients7d}`),
        ),
      ),
    ),
    h('h3', {}, '파일별 내려받기'),
    files.length
      ? h(
          'table',
          {},
          h('thead', {}, h('tr', {}, h('th', {}, '파일'), h('th', { class: 'num' }, '횟수'))),
          h(
            'tbody',
            {},
            files.map(([name, n]) =>
              h('tr', {}, h('td', {}, name), h('td', { class: 'num' }, String(n))),
            ),
          ),
        )
      : h('p', { class: 'muted' }, '아직 없습니다.'),
    h(
      'p',
      { class: 'muted' },
      'PC 수는 정책을 받아 간 서로 다른 주소의 수입니다(같은 프록시 뒤의 PC는 하나로 셈).',
    ),
  );
}

/** Company skills in skills.zip (ADR 0029). */
function renderSkills(s) {
  const list = s.skills ?? [];
  $('skills').replaceChildren(
    list.length === 0
      ? h(
          'p',
          { class: 'muted' },
          '배포 중인 회사 스킬이 없습니다(관리자 화면의 "회사 스킬" 또는 prepare-policy).',
        )
      : h(
          'table',
          {},
          h('thead', {}, h('tr', {}, h('th', {}, '스킬'), h('th', {}, '언제 쓰나'))),
          h(
            'tbody',
            {},
            list.map((k) => h('tr', {}, h('td', {}, k.name), h('td', {}, k.description))),
          ),
        ),
  );
}

function renderFiles(s) {
  const m = s.mirror;
  if (!m.present) {
    $('files').replaceChildren(
      h('p', { class: 'muted' }, '미러 폴더가 없습니다. make-mirror 로 만드세요.'),
    );
    return;
  }
  const link = (name) =>
    s.publicUrl
      ? h('a', { href: `${s.publicUrl}/mirror/${encodeURIComponent(name)}` }, name)
      : name;
  $('files').replaceChildren(
    h(
      'table',
      {},
      h(
        'thead',
        {},
        h(
          'tr',
          {},
          h('th', {}, '파일'),
          h('th', {}, '버전'),
          h('th', { class: 'num' }, '크기'),
          h('th', {}, '바뀐 때'),
          h('th', {}, 'SHA-256'),
        ),
      ),
      h(
        'tbody',
        {},
        m.files.map((f) =>
          h(
            'tr',
            {},
            h(
              'td',
              {},
              link(f.name),
              f.version && f.version === m.latest ? h('span', { class: 'tag ok' }, '최신') : null,
            ),
            h('td', {}, f.version ?? ''),
            h('td', { class: 'num' }, bytes(f.size)),
            h('td', {}, when(f.modified)),
            h(
              'td',
              {},
              f.sha256 ? h('code', { title: f.sha256 }, `${f.sha256.slice(0, 12)}…`) : '',
            ),
          ),
        ),
      ),
    ),
  );
}

async function load() {
  try {
    const s = await api('api/status');
    $('updated').textContent = `· ${when(s.generatedAt)}`;
    renderAlerts(s);
    renderCards(s);
    renderInstall(s);
    renderPolicy(s);
    renderSkills(s);
    renderStats(s);
    renderFiles(s);
  } catch (error) {
    $('alerts').replaceChildren(notice('bad', `상태를 불러오지 못했습니다: ${error.message}`));
  }
}

headerUser($('user'));
load();
setInterval(load, 60_000);
