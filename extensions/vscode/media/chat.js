// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

// Chat view script. It only renders snapshots from the extension host and
// posts the person's input back; text is always set with textContent, never
// parsed as HTML. Answers arrive as a Markdown block tree (src/markdown.ts).
(function () {
  const vscode = acquireVsCodeApi();
  const $ = (id) => document.getElementById(id);
  const rowsEl = $('rows');
  const approvalsEl = $('approvals');
  const questionsEl = $('questions');
  const input = $('input');
  const sendButton = $('send');
  const cancelButton = $('cancel');
  // The model under the input: a click opens the server and model picker (ADR 0042).
  const metaEl = $('meta');
  const chooseModel = () => vscode.postMessage({ type: 'command', command: 'chooseModel' });
  metaEl.addEventListener('click', chooseModel);
  metaEl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      chooseModel();
    }
  });
  const MODE_LABELS = {
    research: '자료 조사',
    plan: 'Plan',
    manual: '수동',
    'auto-edit': '편집 자동',
    auto: '자동',
  };
  const TOOL_MARK = { running: '…', ok: '✓', failed: '✗', denied: '⊘' };
  let snapshot = null;
  let draft = '';
  // Typed answers to open questions survive redraws.
  const typed = new Map();

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function button(label, className, onClick) {
    const b = el('button', className, label);
    b.type = 'button';
    b.onclick = onClick;
    return b;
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

  // ---- Markdown block tree → DOM (text only) ----

  function inlines(nodes, parent) {
    for (const n of nodes) {
      if (n.t === 'text') parent.appendChild(document.createTextNode(n.s));
      else if (n.t === 'code') parent.appendChild(el('code', '', n.s));
      else if (n.t === 'strong') inlines(n.c, parent.appendChild(el('strong')));
      else if (n.t === 'em') inlines(n.c, parent.appendChild(el('em')));
      else if (n.t === 'link' && /^https?:\/\//i.test(n.href)) {
        const a = el('a');
        a.href = n.href;
        a.title = n.href;
        inlines(n.c, a);
        parent.appendChild(a);
      }
    }
    return parent;
  }

  function blocks(list) {
    const box = el('div', 'md');
    for (const b of list) {
      if (b.t === 'p') box.appendChild(inlines(b.c, el('p')));
      else if (b.t === 'h')
        box.appendChild(inlines(b.c, el(`h${Math.min(6, Math.max(1, b.level))}`)));
      else if (b.t === 'code') {
        const pre = el('pre', 'code');
        if (b.lang) pre.appendChild(el('span', 'lang', b.lang));
        const copy = button('복사', 'copy', () => vscode.postMessage({ type: 'copy', text: b.s }));
        pre.appendChild(copy);
        pre.appendChild(el('code', '', b.s));
        box.appendChild(pre);
      } else if (b.t === 'list') {
        const list = el(b.ordered ? 'ol' : 'ul');
        if (b.ordered && b.start !== 1) list.start = b.start;
        for (const item of b.items) {
          const li = inlines(item.c, el('li'));
          li.style.marginLeft = `${item.depth * 1.2}em`;
          list.appendChild(li);
        }
        box.appendChild(list);
      } else if (b.t === 'quote') box.appendChild(inlines(b.c, el('blockquote')));
      else if (b.t === 'hr') box.appendChild(el('hr'));
      else if (b.t === 'table') {
        const table = el('table');
        const head = el('tr');
        for (const cell of b.head) head.appendChild(inlines(cell, el('th')));
        table.appendChild(el('thead')).appendChild(head);
        const body = table.appendChild(el('tbody'));
        for (const row of b.rows) {
          const tr = el('tr');
          for (const cell of row) tr.appendChild(inlines(cell, el('td')));
          body.appendChild(tr);
        }
        box.appendChild(table);
      }
    }
    return box;
  }

  function renderRow(row, index) {
    switch (row.kind) {
      case 'user':
        return el('div', 'row user', row.text);
      case 'assistant': {
        const box = el('div', `row assistant${row.streaming ? ' streaming' : ''}`);
        if (row.blocks) box.appendChild(blocks(row.blocks));
        else box.textContent = row.text;
        return box;
      }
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
        const buttons = el('div', 'buttons');
        buttons.append(
          button('편집기에서 diff 보기', '', () =>
            vscode.postMessage({ type: 'openDiff', row: index }),
          ),
          button('파일 열기', '', () => vscode.postMessage({ type: 'openFile', row: index })),
        );
        box.appendChild(buttons);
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
    buttons.append(
      button('이번만 허용', 'primary', () =>
        vscode.postMessage({ type: 'approve', id: approval.id, scope: 'once' }),
      ),
      button(r.grantLabel ? `이 세션 동안 허용 (${r.grantLabel})` : '이 세션 동안 허용', '', () =>
        vscode.postMessage({ type: 'approve', id: approval.id, scope: 'session' }),
      ),
      button('거부', 'deny', () => vscode.postMessage({ type: 'deny', id: approval.id })),
    );
    if (r.preview) {
      buttons.append(
        button('편집기에서 diff 보기', '', () =>
          vscode.postMessage({ type: 'openDiff', approval: approval.id }),
        ),
      );
    }
    card.appendChild(buttons);
    return card;
  }

  function renderQuestion(q) {
    const answer = (value) => {
      typed.delete(q.id);
      vscode.postMessage({ type: 'answerQuestion', id: q.id, answer: value });
    };
    const card = el('div', 'approval question');
    card.appendChild(el('div', 'title', '? 흑곰의 질문'));
    card.appendChild(el('div', 'text', q.question.question));
    const options = el('div', 'options');
    q.question.options.forEach((option, index) => {
      options.appendChild(
        button(`${index + 1}. ${option}`, index === 0 ? 'primary' : '', () =>
          answer({ kind: 'choice', index }),
        ),
      );
    });
    card.appendChild(options);
    const own = el('div', 'own');
    const field = el('input');
    field.type = 'text';
    field.placeholder = '직접 입력 (Enter)';
    field.value = typed.get(q.id) ?? '';
    field.oninput = () => typed.set(q.id, field.value);
    field.onkeydown = (event) => {
      if (event.key === 'Enter' && !event.isComposing && field.value.trim() !== '') {
        event.preventDefault();
        answer({ kind: 'text', text: field.value });
      }
    };
    own.append(
      field,
      button('보내기', '', () => {
        if (field.value.trim() !== '') answer({ kind: 'text', text: field.value });
      }),
    );
    card.appendChild(own);
    const buttons = el('div', 'buttons');
    buttons.append(button('답하지 않기', 'deny', () => answer({ kind: 'dismissed' })));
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
      const buttons = el('div', 'buttons');
      buttons.append(
        button('다시 시작', '', () => vscode.postMessage({ type: 'command', command: 'restart' })),
        button('진단 출력 보기', '', () =>
          vscode.postMessage({ type: 'command', command: 'showLog' }),
        ),
      );
      problem.appendChild(buttons);
    }

    const atBottom = rowsEl.scrollHeight - rowsEl.scrollTop - rowsEl.clientHeight < 40;
    const open = new Set([...rowsEl.querySelectorAll('details[open]')].map((d) => d.dataset.index));
    rowsEl.replaceChildren(
      ...s.rows.map((row, i) => {
        const node = renderRow(row, i);
        node.dataset.index = String(i);
        if (node.tagName === 'DETAILS' && open.has(String(i))) node.open = true;
        return node;
      }),
    );
    if (s.connection === 'starting')
      rowsEl.appendChild(el('div', 'row notice', '흑곰에 연결하는 중…'));
    if (atBottom) rowsEl.scrollTop = rowsEl.scrollHeight;

    // Keep focus in a typed answer while the view redraws.
    const focused = document.activeElement;
    const focusedQuestion =
      focused && focused.closest && focused.closest('.question') ? focused.selectionStart : null;
    questionsEl.replaceChildren(...(s.questions || []).map(renderQuestion));
    for (const [id] of typed) {
      if (!(s.questions || []).some((q) => q.id === id)) typed.delete(id);
    }
    if (focusedQuestion !== null) {
      const field = questionsEl.querySelector('input');
      if (field) {
        field.focus();
        field.setSelectionRange(focusedQuestion, focusedQuestion);
      }
    }
    approvalsEl.replaceChildren(...s.approvals.map(renderApproval));

    const ready = s.connection === 'ready';
    sendButton.disabled = !ready || s.busy;
    cancelButton.hidden = !s.busy;
    const meta = $('meta');
    if (s.state) {
      const mode = MODE_LABELS[s.state.mode] || s.state.mode;
      // Changes held until the answer ends show as "지금 → 다음" (0.10.7+).
      const pending = s.state.pending || {};
      const model = pending.model ? `${s.state.model} → ${pending.model}` : s.state.model;
      const next = pending.mode ? ` → ${MODE_LABELS[pending.mode] || pending.mode}` : '';
      meta.textContent = `${model} · ${mode}${next}${unisolated ? ' · 격리 없음' : ''}`;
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
    // Text to look over before sending (an MCP prompt, ADR 0042 stage 3).
    if (message && message.type === 'fill' && typeof message.text === 'string') {
      input.value = message.text;
      draft = message.text;
      input.focus();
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
