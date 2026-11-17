// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { describe, expect, it } from 'vitest';
import {
  changedKeys,
  formKey,
  formLayout,
  formValues,
  openForm,
  sandboxForm,
  textWidth,
  wrapWords,
} from '@blackbear/tui';
import type {
  FormSpec,
  FormState,
  Key,
  SandboxChange,
  SandboxPort,
  SandboxView,
} from '@blackbear/tui';

const spec = (over: Partial<FormSpec> = {}): FormSpec => ({
  title: '시험',
  fields: [
    { key: 'url', label: '주소', kind: 'text', value: '', required: true },
    {
      key: 'kind',
      label: '종류',
      kind: 'choice',
      value: 'a',
      choices: [
        { value: 'a', label: 'A' },
        { value: 'b', label: 'B' },
      ],
    },
    { key: 'on', label: '켜기', kind: 'toggle', value: 'off' },
  ],
  submitLabel: '저장',
  submit: () => Promise.resolve([]),
  ...over,
});

function press(state: FormState, ...keys: Key[]): FormState {
  let s = state;
  for (const key of keys) {
    const action = formKey(s, key);
    if (action.type === 'update' || action.type === 'submit') s = action.state;
  }
  return s;
}
const text = (t: string): Key => ({ type: 'text', text: t });

describe('form dialog', () => {
  it('edits text at the caret, with wide characters and pasted line breaks removed', () => {
    let s = press(openForm(spec()), text('abc'), { type: 'move', to: 'left' }, text('한'));
    expect(formValues(s)['url']).toBe('ab한c');
    s = press(s, { type: 'backspace' }, { type: 'paste', text: 'x\r\ny' }, { type: 'delete' });
    expect(formValues(s)['url']).toBe('abxy');
    s = press(s, { type: 'ctrl', key: 'u' });
    expect(formValues(s)['url']).toBe('');
  });

  it('moves between fields, changes choices and switches, and reports what changed', () => {
    let s = press(
      openForm(spec()),
      text('http://x'),
      { type: 'tab' },
      { type: 'move', to: 'right' },
    );
    expect(formValues(s)['kind']).toBe('b');
    s = press(s, { type: 'move', to: 'right' }); // wraps
    expect(formValues(s)['kind']).toBe('a');
    s = press(s, { type: 'move', to: 'down' }, text(' '));
    expect(formValues(s)['on']).toBe('on');
    expect(changedKeys(s)).toEqual(['url', 'on']);
    // Shift+Tab from the first field goes to the submit button.
    s = press(s, { type: 'move', to: 'up' }, { type: 'move', to: 'up' }, { type: 'shift-tab' });
    expect(s.focus).toBe(3);
  });

  it('submits only valid values, pointing at the first problem', () => {
    const empty = formKey(openForm(spec()), { type: 'ctrl', key: 's' });
    expect(empty).toMatchObject({
      type: 'update',
      state: { focus: 0, error: '주소을(를) 입력하세요.' },
    });
    const strict = spec({
      fields: [
        {
          key: 'n',
          label: '수',
          kind: 'text',
          value: '',
          validate: (v) => (/^\d+$/.test(v) ? null : '숫자를 넣으세요.'),
        },
      ],
    });
    // An optional field left empty is not validated.
    expect(formKey(openForm(strict), { type: 'enter' }).type).toBe('submit');
    const bad = formKey(press(openForm(strict), text('x')), { type: 'enter' });
    expect(bad).toMatchObject({ type: 'update', state: { error: '숫자를 넣으세요.' } });
    // While busy only Esc does anything.
    const busy = { ...openForm(strict), busy: true };
    expect(formKey(busy, text('1')).type).toBe('none');
    expect(formKey(busy, { type: 'escape' }).type).toBe('cancel');
  });

  it('draws a centered box that fits, with the cursor in the focused text field', () => {
    const s = press(openForm(spec({ intro: ['설명'] })), text('http://한글'));
    const layout = formLayout(s, 60, 16);
    expect(layout.rows).toHaveLength(16);
    for (const row of layout.rows) expect(textWidth(row.indent + row.text)).toBeLessThanOrEqual(60);
    const top = layout.rows.findIndex((r) => r.tone === 'border');
    expect(top).toBeGreaterThan(0);
    const focused = layout.rows.findIndex((r) => r.tone === 'focused');
    expect(layout.cursor?.row).toBe(focused);
    const line = layout.rows[focused];
    // The cursor sits right after the typed text.
    const before = (line?.indent ?? '') + (line?.text ?? '');
    const at = before.indexOf('http://한글');
    expect(layout.cursor?.column).toBe(textWidth(before.slice(0, at)) + textWidth('http://한글'));
    // A long value scrolls instead of overflowing; a short area keeps the focused field.
    const long = press(openForm(spec()), text('x'.repeat(200)));
    const narrow = formLayout(long, 40, 6);
    for (const row of narrow.rows) expect(textWidth(row.indent + row.text)).toBeLessThanOrEqual(40);
    expect(narrow.rows.some((r) => r.tone === 'focused')).toBe(true);
    expect(narrow.cursor).not.toBeNull();
  });
});

describe('form layout on a real screen (found in the terminal check)', () => {
  it('gives labels the room of the longest one and wraps long intro, help and errors', () => {
    const long = spec({
      intro: [
        '내 설정 파일: C:\\Users\\someone\\AppData\\Local\\Temp\\a-very-long-folder-name\\config.json',
      ],
      fields: [
        {
          key: 'a',
          label: '모델 호출 한도(한 요청)',
          kind: 'text',
          value: '12',
          help: '지금 12회 · 관리자 12회까지, 한도에서 계속할지 물음 · 바로 적용 · 아주 긴 설명이 이어집니다',
        },
      ],
    });
    const s = {
      ...openForm(long),
      error:
        '관리자 정책이 허용하지 않은 주소라 등록할 수 없습니다(허용 목록에 없음). network.model.allow에 있어야 합니다.',
    };
    const text = formLayout(s, 70, 30)
      .rows.map((r) => r.text)
      .join('\n');
    expect(text).toContain('모델 호출 한도(한 요청)');
    expect(text).not.toContain('…');
    // The long path is one word, so it continues on the next rows: joined, it is whole.
    const joined = formLayout(s, 70, 30)
      .rows.map((r) => r.text.replace(/^│ /, '').replace(/ *│$/, ''))
      .join('');
    expect(joined).toContain(
      'C:\\Users\\someone\\AppData\\Local\\Temp\\a-very-long-folder-name\\config.json',
    );
    expect(text).toContain('있어야 합니다.');
    for (const row of formLayout(s, 70, 30).rows) {
      expect(textWidth(row.indent + row.text)).toBeLessThanOrEqual(70);
    }
  });

  it('wraps at spaces and cuts only words longer than a line', () => {
    expect(wrapWords('하나 둘 셋 넷', 7)).toEqual(['하나 둘', '셋 넷']);
    expect(wrapWords('abcdefghij', 4)).toEqual(['abcd', 'efgh', 'ij']);
    expect(wrapWords('짧음', 10)).toEqual(['짧음']);
  });

  it('has no cursor on a choice or a switch', () => {
    const onChoice = press(openForm(spec()), { type: 'tab' });
    expect(formLayout(onChoice, 80, 20).cursor).toBeNull();
  });
});

describe('/sandbox dialog', () => {
  it('sends only what changed and reports the result', async () => {
    let view: SandboxView = {
      enabled: true,
      isolation: 'wsl',
      choices: [
        { id: 'wsl', label: 'WSL 격리', level: 'L2' },
        { id: 'none', label: '격리 없음', level: 'L0' },
      ],
      label: 'WSL 격리',
      level: 'L2',
      writable: ['.'],
      gitWritable: false,
      showHome: false,
      network: 'deny-all',
    };
    const sent: SandboxChange[] = [];
    const port: SandboxPort = {
      view: () => view,
      set: (change) => {
        sent.push(change);
        view = {
          ...view,
          writable: change.writable ?? view.writable,
          network: change.network ?? view.network,
        };
        return ['참고: 관리자 범위 안에서 적용'];
      },
      check: () => Promise.resolve('ok'),
    };
    const form = sandboxForm(port);
    let s = openForm(form);
    expect(await form.submit(formValues(s), changedKeys(s))).toEqual(['바뀐 설정이 없습니다.']);
    s = press(
      s,
      { type: 'tab' },
      { type: 'ctrl', key: 'u' },
      text('src test'),
      { type: 'tab' },
      { type: 'tab' },
      { type: 'tab' },
      text(' '),
    );
    const out = await form.submit(formValues(s), changedKeys(s));
    expect(sent).toEqual([{ writable: ['src', 'test'], network: 'allowlist' }]);
    expect(out[0]).toContain('쓰기 src, test');
    expect(out[0]).toContain('네트워크 허용 목록');
    expect(out[1]).toBe('참고: 관리자 범위 안에서 적용');
  });

  it('says so when the admin policy leaves only one place to run', () => {
    const one: SandboxView = {
      enabled: true,
      isolation: 'none',
      choices: [{ id: 'none', label: '격리 없음', level: 'L0' }],
      label: '격리 없음',
      level: 'L0',
      writable: ['.'],
      gitWritable: false,
      showHome: false,
      network: 'deny-all',
    };
    const port: SandboxPort = {
      view: () => one,
      set: () => [],
      check: () => Promise.resolve('ok'),
    };
    const s = openForm(sandboxForm(port));
    const shown = formLayout(s, 100, 30)
      .rows.map((r) => r.text)
      .join('\n');
    expect(shown).toContain('격리 없음 (L0) (고를 수 있는 것이 이것뿐)');
    expect(shown).not.toContain('◀');
    expect(shown).toContain('execution.isolation');
    // ←→ and Space leave it as it is.
    const moved = press(s, { type: 'move', to: 'right' }, text(' '));
    expect(changedKeys(moved)).toEqual([]);
  });
});
