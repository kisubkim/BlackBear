// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

// Admin page: build the policy and config.json, sign in the browser, publish.

import { api, day, download, h, notice } from './common.js';
import { renderConfigForm } from './config-form.js';
import { renderPolicyForm } from './policy-form.js';
import { importPrivateKey, matchKey, signPolicy } from './sign.js';
import { renderUsage } from './usage.js';

const $ = (id) => document.getElementById(id);
const clone = (v) => JSON.parse(JSON.stringify(v));
const show = (slot, ...nodes) =>
  $(slot).replaceChildren(...nodes.filter((n) => n !== null && n !== undefined && n !== false));

let server = null; // GET api/admin/policy
let templates = { policies: [], configs: [] };
let policy = { schemaVersion: 3 };
let config = {};

// ---------- tabs and session ----------

for (const b of document.querySelectorAll('#tabs button')) {
  b.addEventListener('click', () => {
    for (const x of document.querySelectorAll('#tabs button')) x.classList.toggle('on', x === b);
    for (const p of document.querySelectorAll('[data-panel]'))
      p.hidden = p.dataset.panel !== b.dataset.tab;
    if (b.dataset.tab === 'audit') loadAudit();
    if (b.dataset.tab === 'skills') loadSkills();
    if (b.dataset.tab === 'usage') loadUsage();
  });
}

$('logout').addEventListener('click', async () => {
  await api('api/logout', { method: 'POST', body: {} }).catch(() => undefined);
  location.href = './';
});

/** Any 401 means the session ended: back to the login page. */
async function call(path, options) {
  try {
    return await api(path, options);
  } catch (error) {
    if (error.status === 401) location.href = 'login';
    throw error;
  }
}

// ---------- policy ----------

const policyJson = $('policy-json');
const policyChanged = () => {
  policyJson.value = JSON.stringify(policy, null, 2);
  show('policy-check-result');
};
const renderPolicy = () => {
  renderPolicyForm($('policy-form'), () => policy, policyChanged);
  policyChanged();
};

function startButtons() {
  const start = (label, value) => {
    const b = h('button', { type: 'button' }, label);
    b.addEventListener('click', () => {
      if (!confirm(`지금 양식의 내용을 "${label}"로 바꿀까요?`)) return;
      policy = clone(value);
      renderPolicy();
    });
    return b;
  };
  $('policy-start').replaceChildren(
    h('span', { class: 'muted' }, '시작점:'),
    server.policy ? start(`지금 배포 중(버전 ${server.version})`, server.policy) : null,
    ...templates.policies.map((t) => start(t.label, t.json)),
  );
}

function signInfo() {
  const s = server.signing;
  $('signing-upload').hidden = Boolean(s);
  show(
    'sign-info',
    h(
      'p',
      {},
      `정책 서버: ${server.version ? `버전 ${server.version}, 만료 ${day(server.expiresAt)}` : '아직 정책 없음'}`,
    ),
    h(
      'p',
      {},
      s
        ? `공개 키: ${s.keys.map((k) => k.kid).join(', ')} (이 키 중 하나의 개인 키로 서명해야 올라갑니다. 키를 바꾸려면 서버에서 publish-policy)`
        : '정책 서버에 공개 키가 없습니다. 처음 올릴 때 공개 키 파일도 고르세요.',
    ),
    h(
      'p',
      {},
      `PC가 확인할 주소: ${s?.remote?.url ?? server.remoteUrl ?? '(콘솔에 --public-url 이 없어 모름)'}`,
    ),
    server.checker
      ? null
      : notice(
          'warn',
          '이 서버에 흑곰이 없어 정책 검사를 하지 못합니다. 올리기 전에 관리 PC에서 blackbear policy check 로 확인하세요.',
        ),
  );
  $('sign-version').value = String(server.nextVersion);
  if (!$('sign-expires').value) {
    $('sign-expires').value = new Date(Date.now() + 180 * 86_400_000).toISOString().slice(0, 10);
  }
}

async function checkPolicy() {
  const r = await call('api/admin/policy/check', { method: 'POST', body: { policy } });
  show(
    'policy-check-result',
    r.ok === null ? notice('warn', r.output) : h('pre', { class: r.ok ? 'ok' : 'bad' }, r.output),
  );
  return r.ok;
}

$('policy-check').addEventListener('click', () =>
  checkPolicy().catch((e) => show('policy-check-result', notice('bad', e.message))),
);
$('policy-apply').addEventListener('click', () => {
  try {
    policy = JSON.parse(policyJson.value);
    renderPolicy();
  } catch (error) {
    show('policy-check-result', notice('bad', `JSON이 아닙니다: ${error.message}`));
  }
});
$('policy-download').addEventListener('click', () =>
  download('policy.json', `${JSON.stringify(policy, null, 2)}\n`),
);

/** Reads the key files, signs in the browser; returns what to publish or save. */
async function signNow() {
  const keyFile = $('sign-key').files[0];
  if (!keyFile) throw new Error('개인 키 파일을 고르세요');
  const version = Number($('sign-version').value);
  if (!Number.isInteger(version) || version < server.nextVersion) {
    throw new Error(`정책 버전은 ${server.nextVersion} 이상이어야 합니다`);
  }
  const expires = $('sign-expires').value;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(expires) || new Date(`${expires}T23:59:59Z`) <= new Date()) {
    throw new Error('만료일을 오늘 이후로 정하세요');
  }
  let signing = server.signing ? clone(server.signing) : null;
  if (!signing) {
    const file = $('sign-public').files[0];
    if (!file)
      throw new Error('정책 서버에 공개 키가 없으니 공개 키 파일(policy-signing.json)도 고르세요');
    signing = JSON.parse(await file.text());
  }
  if (!signing.remote?.url) {
    if (!server.remoteUrl)
      throw new Error('정책 서버 주소를 몰라 공개 키 파일에 넣을 수 없습니다(콘솔의 --public-url)');
    signing.remote = { url: server.remoteUrl, refreshMinutes: 60 };
  }
  if (server.checker && (await checkPolicy()) === false)
    throw new Error('정책이 유효하지 않아 서명하지 않았습니다(아래 검사 결과)');
  const { key, publicKey } = await importPrivateKey(await keyFile.text());
  const kid = matchKey(signing, publicKey);
  if (!kid) throw new Error('이 개인 키는 공개 키 파일의 어느 키와도 짝이 아닙니다');
  // The served skills.zip's hash goes into the policy (ADR 0038), so PCs fetch that one.
  const fresh = await call('api/admin/policy');
  policy.skills = { ...(policy.skills ?? {}) };
  if (fresh.skillsSha256) policy.skills.zipSha256 = fresh.skillsSha256;
  else Reflect.deleteProperty(policy.skills, 'zipSha256');
  if (Object.keys(policy.skills).length === 0) Reflect.deleteProperty(policy, 'skills');
  policyChanged();
  const signed = await signPolicy(policy, { key, kid, version, expires });
  $('sign-key').value = '';
  return { signed, signing, kid, version, expires };
}

async function withButton(button, slot, work) {
  button.disabled = true;
  try {
    await work();
  } catch (error) {
    show(slot, notice('bad', error.message));
  } finally {
    button.disabled = false;
  }
}

$('publish').addEventListener('click', (e) =>
  withButton(e.currentTarget, 'sign-result', async () => {
    const s = await signNow();
    if (
      !confirm(
        `버전 ${s.version}(키 ${s.kid}, 만료 ${s.expires})을 정책 서버에 올릴까요? PC는 다음 시작 때 받아 갑니다.`,
      )
    )
      return;
    const r = await call('api/admin/policy/publish', {
      method: 'POST',
      body: { signed: s.signed, ...(server.signing ? {} : { signing: s.signing }) },
    });
    show('sign-result', notice('ok', ...r.lines));
    await loadServer();
  }),
);

$('sign-download').addEventListener('click', (e) =>
  withButton(e.currentTarget, 'sign-result', async () => {
    const s = await signNow();
    download('policy.json', `${JSON.stringify(s.signed, null, 2)}\n`);
    download('policy-signing.json', `${JSON.stringify(s.signing, null, 2)}\n`);
    show(
      'sign-result',
      notice(
        'ok',
        `버전 ${s.version}을 서명해 두 파일을 내려받았습니다.`,
        '처음 설치하는 PC에 MSI POLICYDIR이나 install-policy 로 넣을 때 씁니다(이 두 파일만 한 폴더에).',
      ),
    );
  }),
);

async function loadServer() {
  server = await call('api/admin/policy');
  signInfo();
  startButtons();
}

// ---------- config.json ----------

const configJson = $('config-json');
const configChanged = () => {
  configJson.value = JSON.stringify(config, null, 2);
  show('config-check-result');
};
const renderConfig = () => {
  renderConfigForm($('config-form'), () => config, configChanged);
  configChanged();
};

function configStart() {
  const start = (label, value) => {
    const b = h('button', { type: 'button' }, label);
    b.addEventListener('click', () => {
      if (!confirm(`지금 양식의 내용을 "${label}"로 바꿀까요?`)) return;
      config = clone(value);
      renderConfig();
    });
    return b;
  };
  $('config-start').replaceChildren(
    h('span', { class: 'muted' }, '시작점:'),
    start('빈 설정', {}),
    ...templates.configs.map((t) => start(t.label, t.json)),
  );
}

$('config-check').addEventListener('click', async () => {
  try {
    const r = await call('api/admin/config/check', { method: 'POST', body: { config } });
    show(
      'config-check-result',
      r.ok === null ? notice('warn', r.output) : h('pre', { class: r.ok ? 'ok' : 'bad' }, r.output),
    );
  } catch (error) {
    show('config-check-result', notice('bad', error.message));
  }
});
$('config-apply').addEventListener('click', () => {
  try {
    config = JSON.parse(configJson.value);
    renderConfig();
  } catch (error) {
    show('config-check-result', notice('bad', `JSON이 아닙니다: ${error.message}`));
  }
});
$('config-download').addEventListener('click', () =>
  download('config.json', `${JSON.stringify(config, null, 2)}\n`),
);

// ---------- audit ----------

async function loadAudit() {
  try {
    const r = await call('api/admin/audit');
    $('audit').textContent = r.lines.length ? r.lines.join('\n') : '기록이 없습니다.';
  } catch (error) {
    $('audit').textContent = error.message;
  }
}

// ---------- usage (ADR 0036) ----------

async function loadUsage() {
  try {
    renderUsage($('usage'), await call(`api/admin/usage?days=${$('usage-days').value}`));
  } catch (error) {
    $('usage').textContent = error.message;
  }
}
$('usage-days').addEventListener('change', loadUsage);
$('usage-reload').addEventListener('click', loadUsage);

// ---------- company skills (ADR 0029) ----------

let skills = [];
let editing = null; // name of the skill in the editor, null for a new one

function editSkill(s) {
  editing = s ? s.name : null;
  $('skill-title').textContent = s ? `스킬 고치기: ${s.name}` : '새 스킬';
  $('skill-name').value = s?.name ?? '';
  $('skill-name').disabled = Boolean(s);
  $('skill-desc').value = s?.description ?? '';
  $('skill-body').value = s?.body ?? '';
  $('skill-delete').hidden = !s;
  show('skill-result');
}

function renderSkills() {
  if (skills.length === 0) {
    show('skill-list', h('p', { class: 'muted' }, '올라가 있는 회사 스킬이 없습니다.'));
    return;
  }
  show(
    'skill-list',
    h(
      'ul',
      { class: 'files' },
      ...skills.map((s) => {
        const open = h('button', { type: 'button' }, s.name);
        open.addEventListener('click', () => editSkill(s));
        return h(
          'li',
          {},
          open,
          ` ${s.description}`,
          s.files.length > 0
            ? h('span', { class: 'muted' }, ` (파일 ${s.files.length}개 더)`)
            : null,
        );
      }),
    ),
  );
}

async function loadSkills() {
  try {
    const r = await call('api/admin/skills');
    skills = r.skills;
    renderSkills();
    if (r.error) show('skill-result', notice('bad', `skills.zip을 읽지 못했습니다: ${r.error}`));
    else if (r.inPolicy === false)
      show(
        'skill-result',
        notice(
          'warn',
          '배포 중인 정책이 이 스킬 묶음을 아직 모릅니다.',
          'PC가 받아 가려면 정책을 다시 서명해 올리세요(정책 만들기 → 서명하고 올리기). 서명할 때 이 스킬 묶음의 해시가 정책에 들어가고, PC는 정책 서버에서 새 스킬을 받습니다.',
        ),
      );
  } catch (error) {
    show('skill-result', notice('bad', error.message));
  }
}

$('skill-new').addEventListener('click', () => editSkill(null));
$('skill-save').addEventListener('click', async () => {
  const name = editing ?? $('skill-name').value.trim();
  try {
    const r = await call('api/admin/skills/save', {
      method: 'POST',
      body: { name, description: $('skill-desc').value, body: $('skill-body').value },
    });
    skills = r.skills;
    renderSkills();
    editSkill(skills.find((s) => s.name === name) ?? null);
    show(
      'skill-result',
      notice(
        'ok',
        `올렸습니다: ${name}`,
        'PC가 받아 가려면 정책을 다시 서명해 올리세요(정책 만들기 → 서명하고 올리기). 서명할 때 이 스킬 묶음의 해시가 정책에 들어가고, PC는 정책 서버에서 새 스킬을 받습니다.',
      ),
    );
  } catch (error) {
    show('skill-result', notice('bad', error.message));
  }
});
$('skill-delete').addEventListener('click', async () => {
  if (!editing || !confirm(`스킬 ${editing}을(를) 지울까요? 정책 서버의 skills.zip에서 빠집니다.`))
    return;
  try {
    const r = await call('api/admin/skills/delete', { method: 'POST', body: { name: editing } });
    skills = r.skills;
    renderSkills();
    editSkill(null);
    show(
      'skill-result',
      notice(
        'ok',
        '지웠습니다',
        'PC가 받아 가려면 정책을 다시 서명해 올리세요(정책 만들기 → 서명하고 올리기). 서명할 때 이 스킬 묶음의 해시가 정책에 들어가고, PC는 정책 서버에서 새 스킬을 받습니다.',
      ),
    );
  } catch (error) {
    show('skill-result', notice('bad', error.message));
  }
});

// ---------- start ----------

async function init() {
  const me = await api('api/me');
  if (!me.user) {
    location.href = 'login';
    return;
  }
  $('who').textContent = me.user;
  templates = await call('api/admin/templates');
  await loadServer();
  policy = clone(server.policy ?? templates.policies[0]?.json ?? { schemaVersion: 3 });
  renderPolicy();
  config = clone(templates.configs[0]?.json ?? {});
  configStart();
  renderConfig();
}

init().catch((error) => show('message', notice('bad', `불러오지 못했습니다: ${error.message}`)));
