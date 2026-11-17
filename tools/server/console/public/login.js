// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { api, notice } from './common.js';

const form = document.getElementById('form');
const message = document.getElementById('message');

api('api/me')
  .then((me) => {
    if (me.user) location.href = 'admin';
    else if (!me.accounts) {
      message.replaceChildren(
        notice(
          'warn',
          '관리자 계정이 아직 없습니다.',
          '서버에서 add-console-user <이름> 으로 만드세요.',
        ),
      );
    }
  })
  .catch(() => undefined);

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = form.querySelector('button');
  button.disabled = true;
  try {
    await api('api/login', {
      method: 'POST',
      body: { user: form.user.value, password: form.password.value },
    });
    location.href = 'admin';
  } catch (error) {
    form.password.value = '';
    message.replaceChildren(notice('bad', error.message));
  } finally {
    button.disabled = false;
  }
});
