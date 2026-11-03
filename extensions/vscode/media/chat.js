// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

// Chat view script. It only renders snapshots from the extension host and
// posts the person's input back; text is always set with textContent, never
// parsed as HTML.
(function () {
  const vscode = acquireVsCodeApi();
  const $ = (id) => document.getElementById(id);
  const rowsEl = $('rows');
  const approvalsEl = $('approvals');
  const input = $('input');
  const sendButton = $('send');
  const cancelButton = $('cancel');
  const MODE_LABELS = { plan: 'Plan', manual: '수동', 'auto-edit': '편집 자동', auto: '자동' };
  const TOOL_MARK = { running: '…', ok: '✓', failed: '✗', denied: '⊘' };
  let snapshot = null;
  let draft = '';

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function diff(lines) {
    const pre = el('pre', 'diff');
    for (const line of lines) {
      const kind = line.startsWith('@@')
        ? 'hunk'
        : line.startsWith('+')
          ? 'add'
          : line.startsWith('-')
            ? 'del'
            : 'ctx';
      pre.appendChild(el('span', kind, `${line}\n`));
    }
    return pre;
  }

  function renderRow(row) {
    switch (row.kind) {
      case 'user':
        return el('div', 'row user', row.text);
      case 'assistant':
        return el('div', `row assistant${row.streaming ? ' streaming' : ''}`, row.text);
      case 'tool': {
        const box = el('details', `row tool ${row.status}`);
        const summary = el(
          'summary',
          '',
          `${TOOL_MARK[row.status] ?? ''} ${row.name} ${row.summary}${row.result ? ` · ${row.result}` : ''}`,
        );
        box.appendChild(summary);
        if (row.detail) box.appendChild(el('pre', 'detail', row.detail));
        return box;
      }
      case 'file': {
        const p = row.preview;
        const box = el('details', 'row file');
        box.appendChild(
          el(
            'summary',
            '',
            `${p.created ? '새 파일' : '변경'} ${p.path}  +${p.added} -${p.removed}`,
          ),
        );
        box.appendChild(diff(p.lines));
        return box;
      }
      case 'error':
        return el('div', 'row error', row.text);
      default:
        return el('div', 'row notice', row.text);
    }
  }

  function renderApproval(approval) {
    const r = approval.request;
    const card = el('div', 'approval');
    card.appendChild(el('div', 'title', r.details ? r.details.title : `승인 요청: ${r.tool}`));
    card.appendChild(el('div', 'summary', `${r.tool} · ${r.summary}`));
    if (r.preview) {
      card.appendChild(
        el(
          'div',
          'summary',
          `${r.preview.created ? '새 파일' : '변경'} ${r.preview.path}  +${r.preview.added} -${r.preview.removed}`,
        ),
      );
      card.appendChild(diff(r.preview.lines));
    }
    if (r.details) card.appendChild(el('pre', 'detail', r.details.lines.join('\n')));
    const buttons = el('div', 'buttons');
    const once = el('button', 'primary', '이번만 허용');
    once.onclick = () => vscode.postMessage({ type: 'approve', id: approval.id, scope: 'once' });
    const session = el(
      'button',
      '',
      r.grantLabel ? `이 세션 동안 허용 (${r.grantLabel})` : '이 세션 동안 허용',
    );
    session.onclick = () =>
      vscode.postMessage({ type: 'approve', id: approval.id, scope: 'session' });
    const deny = el('button', 'deny', '거부');
    deny.onclick = () => vscode.postMessage({ type: 'deny', id: approval.id });
    buttons.append(once, session, deny);
    card.appendChild(buttons);
    return card;
  }

  function render() {
    const s = snapshot;
    if (!s) return;
    const banner = $('banner');
    const unisolated = s.state && s.state.exec && s.state.exec.level === 'L0';
    banner.hidden = !unisolated;
    banner.textContent = unisolated
      ? '⚠ 격리 없음: 명령이 이 PC의 사용자 권한으로 실행되고 파일·네트워크 제한이 없습니다.'
      : '';
    const problem = $('problem');
    problem.hidden = !s.problem;
    problem.replaceChildren();
    if (s.problem) {
      problem.appendChild(el('div', '', s.problem));
      const restart = el('button', '', '다시 시작');
      restart.onclick = () => vscode.postMessage({ type: 'command', command: 'restart' });
      const log = el('button', '', '진단 출력 보기');
      log.onclick = () => vscode.postMessage({ type: 'command', command: 'showLog' });
      const buttons = el('div', 'buttons');
      buttons.append(restart, log);
      problem.appendChild(buttons);
    }

    const atBottom = rowsEl.scrollHeight - rowsEl.scrollTop - rowsEl.clientHeight < 40;
    const open = new Set([...rowsEl.querySelectorAll('details[open]')].map((d) => d.dataset.index));
    rowsEl.replaceChildren(
      ...s.rows.map((row, i) => {
        const node = renderRow(row);
        node.dataset.index = String(i);
        if (node.tagName === 'DETAILS' && open.has(String(i))) node.open = true;
        return node;
      }),
    );
    if (s.connection === 'starting')
      rowsEl.appendChild(el('div', 'row notice', '흑곰에 연결하는 중…'));
    if (atBottom) rowsEl.scrollTop = rowsEl.scrollHeight;

    approvalsEl.replaceChildren(...s.approvals.map(renderApproval));

    const ready = s.connection === 'ready';
    sendButton.disabled = !ready || s.busy;
    cancelButton.hidden = !s.busy;
    const meta = $('meta');
    if (s.state) {
      const mode = MODE_LABELS[s.state.mode] || s.state.mode;
      meta.textContent = `${s.state.model} · ${mode}${unisolated ? ' · 격리 없음' : ''}`;
    } else {
      meta.textContent = '';
    }
  }

  window.addEventListener('message', (event) => {
    const message = event.data;
    if (message && message.type === 'snapshot') {
      snapshot = message.snapshot;
      render();
    }
  });

  function submit() {
    const text = input.value;
    if (text.trim() === '' || !snapshot || snapshot.connection !== 'ready' || snapshot.busy) return;
    vscode.postMessage({ type: 'prompt', text });
    input.value = '';
    draft = '';
    vscode.setState({ draft });
  }

  $('composer').addEventListener('submit', (event) => {
    event.preventDefault();
    submit();
  });
  input.addEventListener('keydown', (event) => {
    // Korean IME: Enter that ends a composition must not send.
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      submit();
    }
  });
  input.addEventListener('input', () => {
    draft = input.value;
    vscode.setState({ draft });
  });
  cancelButton.addEventListener('click', () => vscode.postMessage({ type: 'cancel' }));

  const saved = vscode.getState();
  if (saved && typeof saved.draft === 'string') input.value = saved.draft;
  vscode.postMessage({ type: 'ready' });
})();
