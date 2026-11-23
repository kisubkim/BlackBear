// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

// Form fields bound to a path in a JSON object. Each field writes its value
// back and calls `changed()`; keys the form does not know are left alone.

import { h } from './common.js';

export function getPath(obj, path) {
  return path.split('.').reduce((o, k) => (o === null || o === undefined ? undefined : o[k]), obj);
}

/** Sets (or, with undefined, removes) a value; creates the objects on the way. */
export function setPath(obj, path, value) {
  const keys = path.split('.');
  let o = obj;
  for (const k of keys.slice(0, -1)) {
    if (typeof o[k] !== 'object' || o[k] === null || Array.isArray(o[k])) o[k] = {};
    o = o[k];
  }
  const last = keys.at(-1);
  if (value === undefined) Reflect.deleteProperty(o, last);
  else o[last] = value;
}

const lines = (text) =>
  text
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l !== '');

/** Builds fields over `target()` (a function, so a reloaded object is picked up). */
export function fieldKit(target, changed) {
  const row = (label, control, help) =>
    h(
      'div',
      { class: 'field' },
      h('label', {}, label),
      control,
      help ? h('div', { class: 'help' }, help) : null,
    );
  const write = (path, value) => {
    setPath(target(), path, value);
    changed();
  };
  return {
    row,
    bool(path, label, def, help) {
      const v = getPath(target(), path);
      const input = h('input', { type: 'checkbox', checked: v === undefined ? def : v });
      input.addEventListener('change', () => write(path, input.checked));
      return row(label, h('div', {}, input), help);
    },
    select(path, label, options, def, help, { emptyRemoves = false } = {}) {
      const v = getPath(target(), path) ?? def;
      const select = h(
        'select',
        {},
        options.map(([value, text]) =>
          h('option', { value, selected: value === v ? 'selected' : null }, text),
        ),
      );
      select.value = v ?? '';
      // emptyRemoves: true removes this key; a path removes that whole section.
      select.addEventListener('change', () => {
        if (emptyRemoves && select.value === '') {
          write(typeof emptyRemoves === 'string' ? emptyRemoves : path, undefined);
        } else write(path, select.value);
      });
      return row(label, select, help);
    },
    number(path, label, { min, max, optional = false, def } = {}, help) {
      const v = getPath(target(), path);
      const input = h('input', {
        type: 'number',
        min,
        max,
        value: v ?? (optional ? '' : (def ?? '')),
        placeholder: optional ? '비우면 정하지 않음' : null,
      });
      input.addEventListener('change', () => {
        if (input.value === '') write(path, optional ? undefined : def);
        else write(path, Number(input.value));
      });
      return row(label, input, help);
    },
    text(path, label, { placeholder, size = 40 } = {}, help) {
      const v = getPath(target(), path);
      const input = h('input', { type: 'text', value: v ?? '', placeholder, size });
      input.addEventListener('change', () =>
        write(path, input.value.trim() === '' ? undefined : input.value.trim()),
      );
      return row(label, input, help);
    },
    /** A multi-line text kept as one string (empty removes the key). */
    paragraph(path, label, { placeholder, rows = 8 } = {}, help) {
      const v = getPath(target(), path);
      const area = h('textarea', { placeholder, rows }, v ?? '');
      area.addEventListener('change', () =>
        write(path, area.value.trim() === '' ? undefined : area.value.replace(/\s+$/, '')),
      );
      return row(label, area, help);
    },
    lines(path, label, { placeholder } = {}, help) {
      const v = getPath(target(), path) ?? [];
      const area = h('textarea', { placeholder, rows: Math.max(3, v.length + 1) }, v.join('\n'));
      area.addEventListener('change', () => write(path, lines(area.value)));
      return row(label, area, help ?? '한 줄에 하나');
    },
    /** Free-form lines mapped to and from a value. */
    custom(path, label, toText, fromLines, { placeholder } = {}, help) {
      const area = h('textarea', { placeholder, rows: 4 }, toText(getPath(target(), path)));
      area.addEventListener('change', () => {
        try {
          write(path, fromLines(lines(area.value), getPath(target(), path)));
          area.setCustomValidity('');
        } catch (error) {
          area.setCustomValidity(error.message);
          area.reportValidity();
        }
      });
      return row(label, area, help);
    },
    checks(path, label, items, def, help) {
      const current = getPath(target(), path) ?? def;
      const known = new Set(items.map(([v]) => v));
      const boxes = items.map(([value, text]) => {
        const box = h('input', { type: 'checkbox', checked: current.includes(value) });
        box.addEventListener('change', () => {
          const others = (getPath(target(), path) ?? def).filter((v) => !known.has(v));
          const chosen = items
            .filter((_, i) => boxes[i].querySelector('input').checked)
            .map(([v]) => v);
          write(path, [...chosen, ...others]);
        });
        return h('label', {}, box, text);
      });
      const extra = current.filter((v) => !known.has(v));
      return row(
        label,
        h(
          'div',
          { class: 'checks' },
          boxes,
          extra.length ? h('span', { class: 'muted' }, ` (그 밖에: ${extra.join(', ')})`) : null,
        ),
        help,
      );
    },
  };
}
