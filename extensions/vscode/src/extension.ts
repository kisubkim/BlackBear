// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { execFile, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import * as vscode from 'vscode';
import { ChatModel } from './chat.js';
import type { Snapshot } from './chat.js';
import { BlackbearClient } from './client.js';
import { locateBlackbear, serveArgs } from './locate.js';
import type { Launch, Located } from './locate.js';
import {
  defaultInstallDir,
  installFailure,
  launcherIn,
  outdatedNotice,
  parseVersion,
  planCore,
  planQuestion,
} from './setup.js';
import type { CoreInfo } from './setup.js';
import { applyHunks } from './patch.js';
import { MODE_DESCRIPTIONS, MODE_LABELS, isUnisolated } from './protocol.js';
import type {
  ApprovalRequest,
  ChangePreview,
  InitializeResult,
  QuestionAnswer,
  UserQuestion,
} from './protocol.js';

/**
 * VS Code side (ADR 0018): a chat view that talks to the installed Blackbear
 * through `blackbear serve --stdio` (ADR 0017). Policy, modes, isolation and
 * approval rules all stay in Blackbear; the extension only shows them and
 * passes the person's answers back.
 */

/** Messages the webview sends (media/chat.js). */
type ViewMessage =
  | { type: 'ready' }
  | { type: 'prompt'; text: string }
  | { type: 'cancel' }
  | { type: 'approve'; id: string; scope: 'once' | 'session' }
  | { type: 'deny'; id: string }
  | { type: 'answerQuestion'; id: string; answer: QuestionAnswer }
  | { type: 'openDiff'; row?: number; approval?: string }
  | { type: 'openFile'; row: number }
  | { type: 'copy'; text: string }
  | { type: 'command'; command: 'newSession' | 'setMode' | 'restart' | 'showLog' | 'resume' };

/** Read-only documents for the diff editor: the other side of a change. */
export const DIFF_SCHEME = 'blackbear-diff';

class DiffDocuments implements vscode.TextDocumentContentProvider {
  private next = 1;
  private readonly texts = new Map<string, string>();

  /** Keeps the latest documents only; older ones are dropped. */
  add(path: string, text: string, label: string): vscode.Uri {
    const key = String(this.next++);
    this.texts.set(key, text);
    if (this.texts.size > 40) this.texts.delete(this.texts.keys().next().value as string);
    return vscode.Uri.from({ scheme: DIFF_SCHEME, path: `/${label}/${path}`, query: key });
  }

  provideTextDocumentContent(uri: vscode.Uri): string {
    return this.texts.get(uri.query) ?? '';
  }
}

/** How a change was shown: side by side, or the preview itself when that was not possible. */
export type DiffShown = 'side-by-side' | 'preview' | 'refused';

/** Programmatic access for the extension's own integration test (test mode only). */
export interface TestApi {
  start(): Promise<void>;
  send(text: string): Promise<void>;
  snapshot(): Snapshot;
  answer(id: string, approved: boolean): void;
  /** Same request as the mode picker, without the picker. */
  setMode(mode: string): Promise<void>;
  answerQuestion(id: string, answer: QuestionAnswer): void;
  /** Opens the change of a file row (or an open approval) in the diff editor. */
  openDiff(target: { row?: number; approval?: string }): Promise<DiffShown>;
  /** Saved conversations of this folder, then opens the one with `id`. */
  sessionIds(): Promise<string[]>;
  resume(id: string): Promise<void>;
}

class Controller implements vscode.WebviewViewProvider {
  private readonly model = new ChatModel();
  private client: BlackbearClient | undefined;
  private starting: Promise<void> | undefined;
  private view: vscode.WebviewView | undefined;
  private renderTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly status: vscode.StatusBarItem;
  private features: readonly string[] = [];
  /** The next start offers the shipped CLI even when the person said no before. */
  private forceCore = false;

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly output: vscode.OutputChannel,
    private readonly diffs: DiffDocuments,
  ) {
    this.status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50);
    this.status.command = 'blackbear.setMode';
    context.subscriptions.push(this.status);
    this.updateStatus();
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    const media = vscode.Uri.joinPath(this.context.extensionUri, 'media');
    view.webview.options = { enableScripts: true, localResourceRoots: [media] };
    view.webview.html = this.html(view.webview, media);
    view.webview.onDidReceiveMessage((m: ViewMessage) => this.onViewMessage(m));
    view.onDidDispose(() => {
      if (this.view === view) this.view = undefined;
    });
  }

  // ---- Connection ----

  ensureStarted(): Promise<void> {
    if (this.client?.running) return Promise.resolve();
    this.starting ??= this.start().finally(() => {
      this.starting = undefined;
    });
    return this.starting;
  }

  private async start(): Promise<void> {
    const folder = vscode.workspace.workspaceFolders?.[0];
    if (!folder || folder.uri.scheme !== 'file') {
      return this.fail('흑곰은 폴더를 연 뒤에 사용할 수 있습니다.');
    }
    const config = vscode.workspace.getConfiguration('blackbear');
    const force = this.forceCore;
    this.forceCore = false;
    const located = await this.prepareCore(config.get<string>('path', ''), force);
    if (!located.ok) return this.fail(located.message);
    this.model.connection = 'starting';
    this.model.problem = null;
    this.render();
    this.output.appendLine(`흑곰 시작: ${located.from} (작업 폴더 ${folder.uri.fsPath})`);
    const client = new BlackbearClient({
      command: located.launch.command,
      args: serveArgs(located.launch, config.get<string>('configFile', '')),
      cwd: folder.uri.fsPath,
      spawn,
      handlers: {
        onEvent: (event) => {
          this.model.apply(event);
          if (event.type === 'turn_end') this.setBusy(false);
          this.render();
        },
        onApproval: (id, request) => this.onApproval(id, request),
        onApprovalClosed: (id) => {
          this.model.closeApproval(id);
          this.render();
        },
        onQuestion: (id, question) => this.onQuestion(id, question),
        onQuestionClosed: (id) => {
          this.model.closeQuestion(id);
          this.render();
        },
        onStderr: (text) => this.output.append(text),
        onExit: (code, expected) => {
          if (this.client !== client) return;
          this.client = undefined;
          this.setBusy(false);
          this.model.busy = false;
          if (expected) {
            this.model.connection = 'stopped';
          } else {
            this.fail(`흑곰이 종료되었습니다(코드 ${String(code)}). 진단 출력을 확인하세요.`);
          }
          this.render();
        },
      },
    });
    this.client = client;
    let info: InitializeResult;
    try {
      info = await client.start();
    } catch (err) {
      if (this.client === client) this.client = undefined;
      const hint = (err as { data?: { hint?: string } }).data?.hint;
      return this.fail(`${errorText(err)}${hint ? `\n${hint}` : ''}`);
    }
    this.output.appendLine(
      `연결됨: 흑곰 ${info.version}, 프로토콜 ${info.protocolVersion}, 모델 ${info.model}, 모드 ${info.mode}`,
    );
    this.model.connection = 'ready';
    this.model.state = info;
    this.features = info.features ?? [];
    if (info.messages && info.messages.length > 0) this.model.load(info.messages);
    if (info.resumedMessages > 0) {
      this.model.addNotice(`이전 대화(메시지 ${info.resumedMessages}개)를 이어서 진행합니다.`);
    }
    this.updateStatus();
    this.render();
  }

  // ---- The shipped CLI (ADR 0041) ----

  private locate(configured: string): Located {
    return locateBlackbear({
      configured,
      pathEnv: process.env['PATH'] ?? process.env['Path'] ?? '',
      platform: process.platform,
      exists: existsSync,
      fallbacks: [launcherIn(defaultInstallDir(process.platform, process.env), process.platform)],
    });
  }

  /** Finds the CLI and, with the person's consent, installs or updates the one this VSIX carries. */
  private async prepareCore(configured: string, force: boolean): Promise<Located> {
    const located = this.locate(configured);
    const core = readCore(this.context.extensionPath);
    if (!core) {
      if (force)
        void vscode.window.showInformationMessage('이 확장에는 흑곰 CLI가 들어 있지 않습니다.');
      return located;
    }
    // VS Code installs a VSIX of another platform too; its CLI cannot run here.
    if (core.platform && core.platform !== process.platform) {
      const wrong = `이 확장 파일은 ${core.platform === 'win32' ? 'Windows' : 'Linux'}용이라 들어 있는 흑곰 CLI를 이 PC에 설치할 수 없습니다. 이 PC에 맞는 vsix(Windows는 -win32-x64, Linux는 -linux-x64)로 다시 설치하세요.`;
      this.output.appendLine(wrong);
      if (!located.ok) return { ok: false, message: `${located.message}\n${wrong}` };
      return located;
    }
    const plan = planCore({
      bundled: core,
      found: located.ok ? realPath(located.from) : undefined,
      installedVersion: located.ok ? await versionOf(located.launch) : undefined,
      configured: configured.trim() !== '',
      platform: process.platform,
      env: process.env,
      exists: existsSync,
    });
    const notice = outdatedNotice(plan, core.version);
    if (notice) {
      this.output.appendLine(notice);
      this.model.addNotice(notice);
    }
    const question = planQuestion(plan, core.version);
    if (!question || (plan.kind !== 'install' && plan.kind !== 'upgrade')) {
      if (force && plan.kind === 'use') {
        void vscode.window.showInformationMessage(
          '설치된 흑곰이 이 확장과 같거나 더 새 버전입니다.',
        );
      }
      return located;
    }
    const declinedKey = 'blackbear.declinedCore';
    if (
      plan.kind === 'upgrade' &&
      !force &&
      this.context.globalState.get(declinedKey) === core.version
    ) {
      return located;
    }
    const yes = plan.kind === 'install' ? '설치' : '업데이트';
    const answer = await vscode.window.showInformationMessage(question, { modal: true }, yes);
    if (answer !== yes) {
      if (plan.kind === 'upgrade') await this.context.globalState.update(declinedKey, core.version);
      if (located.ok) return located;
      return {
        ok: false,
        message: `${located.message}\n"흑곰: 흑곰 CLI 설치/업데이트" 명령으로 이 확장에 들어 있는 흑곰을 설치할 수 있습니다.`,
      };
    }
    const result = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: `흑곰 ${core.version} 설치 중…` },
      () => installCore(this.context.extensionPath, core, plan.dir),
    );
    this.output.append(result.output);
    if (result.code !== 0)
      return { ok: false, message: installFailure(result.code, result.output) };
    // Terminals opened in this window find the new command before VS Code is restarted.
    const env = this.context.environmentVariableCollection;
    env.persistent = false;
    if (!(process.env['PATH'] ?? process.env['Path'] ?? '').split(delimiter).includes(plan.dir)) {
      env.prepend('PATH', plan.dir + delimiter);
    }
    const done = `흑곰 ${core.version}을 설치했습니다: ${plan.dir}`;
    this.output.appendLine(done);
    this.model.addNotice(done);
    return this.locate(launcherIn(plan.dir, process.platform));
  }

  /** "흑곰: 흑곰 CLI 설치/업데이트": asks again even after a no. */
  async installCore(): Promise<void> {
    this.forceCore = true;
    await this.restart();
  }

  private fail(problem: string): void {
    this.model.connection = 'failed';
    this.model.problem = problem;
    this.output.appendLine(problem);
    this.updateStatus();
    this.render();
  }

  async restart(): Promise<void> {
    await this.client?.stop();
    this.client = undefined;
    this.model.clear();
    this.model.state = null;
    this.setBusy(false);
    await this.ensureStarted();
  }

  async dispose(): Promise<void> {
    await this.client?.stop();
  }

  // ---- Actions ----

  async send(text: string): Promise<void> {
    if (text.trim() === '' || this.model.busy) return;
    await this.ensureStarted();
    const client = this.client;
    if (!client) return;
    this.model.addUser(text);
    this.setBusy(true);
    this.render();
    try {
      const result = await client.prompt(text);
      if (this.model.state) this.model.state.sessionId = result.sessionId;
    } catch (err) {
      this.model.addError(errorText(err));
    } finally {
      this.setBusy(false);
      this.render();
    }
  }

  cancel(): void {
    this.client?.cancel();
  }

  async newSession(): Promise<void> {
    if (!this.client) return;
    try {
      this.model.state = await this.client.newSession();
      this.model.clear();
      this.model.addNotice('새 대화를 시작했습니다.');
    } catch (err) {
      this.model.addError(errorText(err));
    }
    this.render();
  }

  async chooseMode(): Promise<void> {
    await this.ensureStarted();
    const state = this.model.state;
    if (!this.client || !state) return;
    const picked = await vscode.window.showQuickPick(
      state.modes.map((mode) => ({
        label: MODE_LABELS[mode] ?? mode,
        description: mode === state.mode ? '현재' : '',
        detail: MODE_DESCRIPTIONS[mode],
        mode,
      })),
      { title: '흑곰 모드 (관리자 정책이 허용한 모드만 표시)' },
    );
    if (!picked) return;
    try {
      await this.applyMode(picked.mode);
      if (this.model.state?.mode !== picked.mode) {
        void vscode.window.showInformationMessage(
          `관리자 정책에 따라 ${MODE_LABELS[this.model.state?.mode ?? ''] ?? this.model.state?.mode} 모드로 정해졌습니다.`,
        );
      }
    } catch (err) {
      void vscode.window.showErrorMessage(errorText(err));
    }
    this.updateStatus();
    this.render();
  }

  /**
   * Asks the server for a mode. Moving into or out of research mode empties
   * the conversation there (ADR 0021 §8), so the chat view is cleared too.
   */
  private async applyMode(mode: string): Promise<void> {
    if (!this.client) return;
    const result = await this.client.setMode(mode);
    const { conversationReset, ...state } = result;
    this.model.state = state;
    if (conversationReset === true) {
      this.model.clear();
      this.model.addNotice(
        state.mode === 'research'
          ? '자료 조사는 새 대화로 시작합니다. 파일 도구는 조사 폴더 안에서만 동작합니다.'
          : '작업 폴더 작업은 새 대화로 시작합니다.',
      );
    }
  }

  /** Lists the saved conversations of this folder and opens the chosen one. */
  async chooseSession(): Promise<void> {
    await this.ensureStarted();
    const client = this.client;
    if (!client) return;
    if (!this.features.includes('sessions')) {
      void vscode.window.showWarningMessage(
        '설치된 흑곰이 이전 대화 열기를 지원하지 않습니다. 흑곰을 확장과 같은 버전으로 올리세요.',
      );
      return;
    }
    if (this.model.busy) {
      void vscode.window.showWarningMessage('응답이 끝난 뒤에 다른 대화를 열 수 있습니다.');
      return;
    }
    try {
      const list = await client.sessions();
      if (!list.persistence) {
        void vscode.window.showInformationMessage('대화 저장이 꺼져 있어 이전 대화가 없습니다.');
        return;
      }
      const picked = await vscode.window.showQuickPick(
        list.sessions.map((s) => ({
          label: s.title || s.preview || s.id.slice(0, 8),
          description: `${s.current ? '현재 · ' : ''}${new Date(s.updatedAt).toLocaleString()} · 메시지 ${s.messageCount}개`,
          detail: s.preview,
          id: s.id,
        })),
        { title: '흑곰: 이전 대화 열기 (이 작업 폴더)', matchOnDetail: true },
      );
      if (picked) await this.resume(picked.id);
    } catch (err) {
      void vscode.window.showErrorMessage(errorText(err));
    }
  }

  async resume(id: string): Promise<void> {
    if (!this.client) return;
    const result = await this.client.resume(id);
    const { messages, ...state } = result;
    this.model.state = state;
    this.model.clear();
    this.model.load(messages);
    this.model.addNotice('이전 대화를 열었습니다. 이어서 요청할 수 있습니다.');
    this.updateStatus();
    this.render();
  }

  answerQuestion(id: string, answer: QuestionAnswer): void {
    const question = this.model.question(id);
    if (!question) return;
    // Only answers the question can have go back to Blackbear.
    let checked: QuestionAnswer = { kind: 'dismissed' };
    if (answer.kind === 'choice' && question.options[answer.index] !== undefined) {
      checked = { kind: 'choice', index: answer.index };
    } else if (answer.kind === 'text' && typeof answer.text === 'string' && answer.text.trim()) {
      checked = { kind: 'text', text: answer.text.trim() };
    }
    this.client?.answerQuestion(id, checked);
  }

  private onQuestion(id: string, question: UserQuestion): void {
    this.model.openQuestion(id, question);
    this.render();
    if (this.view) this.view.show(true);
    else void vscode.commands.executeCommand('blackbear.chat.focus');
  }

  /** Workspace file of a change; null when the path would leave the folder. */
  private fileOf(preview: ChangePreview): vscode.Uri | null {
    const folder = vscode.workspace.workspaceFolders?.[0];
    const parts = preview.path.split('/');
    if (!folder || preview.path.startsWith('/') || /^[A-Za-z]:/.test(preview.path)) return null;
    if (parts.some((p) => p === '..' || p === '')) return null;
    return vscode.Uri.joinPath(folder.uri, ...parts);
  }

  private async readText(uri: vscode.Uri): Promise<string | null> {
    try {
      return new TextDecoder('utf-8').decode(await vscode.workspace.fs.readFile(uri));
    } catch {
      return null;
    }
  }

  /**
   * Shows a change in the diff editor. A written change (file row) compares
   * the file before it with the file now; an open approval compares the file
   * now with what Blackbear proposes. When the preview was cut or the file
   * changed since, the preview itself opens as a diff document.
   */
  async openDiff(target: { row?: number; approval?: string }): Promise<DiffShown> {
    const applied = target.row !== undefined;
    const preview =
      target.row !== undefined
        ? this.model.rowPreview(target.row)
        : target.approval !== undefined
          ? this.model.approvalPreview(target.approval)
          : undefined;
    if (!preview) return 'refused';
    const file = this.fileOf(preview);
    if (!file) return 'refused';
    const current = preview.created && !applied ? '' : await this.readText(file);
    if (current !== null) {
      if (applied) {
        const before = preview.created ? '' : applyHunks(current, preview.lines, 'reverse');
        if (before !== null) {
          const left = this.diffs.add(preview.path, before, '변경 전');
          await vscode.commands.executeCommand(
            'vscode.diff',
            left,
            file,
            `${preview.path} (흑곰 변경 전 ↔ 지금)`,
          );
          return 'side-by-side';
        }
      } else {
        const after = applyHunks(current, preview.lines, 'forward');
        if (after !== null) {
          const left = preview.created ? this.diffs.add(preview.path, '', '새 파일') : file;
          const right = this.diffs.add(preview.path, after, '흑곰 제안');
          await vscode.commands.executeCommand(
            'vscode.diff',
            left,
            right,
            `${preview.path} (지금 ↔ 흑곰 제안)`,
          );
          return 'side-by-side';
        }
      }
    }
    const doc = await vscode.workspace.openTextDocument(
      this.diffs.add(`${preview.path}.diff`, `${preview.lines.join('\n')}\n`, '미리보기'),
    );
    await vscode.languages.setTextDocumentLanguage(doc, 'diff');
    await vscode.window.showTextDocument(doc, { preview: true });
    return 'preview';
  }

  async openFile(row: number): Promise<void> {
    const preview = this.model.rowPreview(row);
    const file = preview ? this.fileOf(preview) : null;
    if (file) await vscode.window.showTextDocument(file, { preview: true });
  }

  answer(id: string, approved: boolean, scope: 'once' | 'session' = 'once'): void {
    if (!this.model.hasApproval(id)) return;
    this.client?.answerApproval(id, approved ? { approved: true, scope } : { approved: false });
  }

  private onApproval(id: string, request: ApprovalRequest): void {
    this.model.openApproval(id, request);
    this.render();
    // The question is answered in the chat view, so bring it forward.
    if (this.view) this.view.show(true);
    else void vscode.commands.executeCommand('blackbear.chat.focus');
  }

  private onViewMessage(message: ViewMessage): void {
    switch (message.type) {
      case 'ready':
        this.render(true);
        void this.ensureStarted();
        return;
      case 'prompt':
        if (typeof message.text === 'string') void this.send(message.text);
        return;
      case 'cancel':
        this.cancel();
        return;
      case 'approve':
        this.answer(String(message.id), true, message.scope === 'session' ? 'session' : 'once');
        return;
      case 'deny':
        this.answer(String(message.id), false);
        return;
      case 'answerQuestion':
        if (message.answer && typeof message.answer === 'object') {
          this.answerQuestion(String(message.id), message.answer);
        }
        return;
      case 'openDiff':
        void this.openDiff({
          ...(typeof message.row === 'number' ? { row: message.row } : {}),
          ...(typeof message.approval === 'string' ? { approval: message.approval } : {}),
        });
        return;
      case 'copy':
        if (typeof message.text === 'string') {
          void vscode.env.clipboard.writeText(message.text);
          void vscode.window.setStatusBarMessage('흑곰: 코드를 복사했습니다.', 2000);
        }
        return;
      case 'openFile':
        if (typeof message.row === 'number') void this.openFile(message.row);
        return;
      case 'command':
        void vscode.commands.executeCommand(`blackbear.${message.command}`);
        return;
    }
  }

  // ---- Display ----

  snapshot(): Snapshot {
    return this.model.snapshot();
  }

  private setBusy(busy: boolean): void {
    this.model.busy = busy;
    void vscode.commands.executeCommand('setContext', 'blackbear.busy', busy);
  }

  private render(now = false): void {
    if (now) {
      clearTimeout(this.renderTimer);
      this.renderTimer = undefined;
      void this.view?.webview.postMessage({ type: 'snapshot', snapshot: this.model.snapshot() });
      return;
    }
    // Streaming sends many small events; the view is redrawn at most every 40 ms.
    this.renderTimer ??= setTimeout(() => this.render(true), 40);
  }

  private updateStatus(): void {
    const state = this.model.state;
    if (!state) {
      this.status.text = '$(circle-slash) 흑곰';
      this.status.tooltip = this.model.problem ?? '흑곰이 연결되지 않았습니다.';
      this.status.backgroundColor = undefined;
    } else {
      const unisolated = isUnisolated(state.exec);
      this.status.text = `$(hubot) 흑곰: ${MODE_LABELS[state.mode] ?? state.mode}${unisolated ? ' $(warning) 격리 없음' : ''}`;
      this.status.tooltip = [
        `모델 ${state.model}`,
        state.exec ? `명령 실행: ${state.exec.label}` : '명령 실행: 꺼짐',
        '클릭하면 모드를 바꿉니다.',
      ].join('\n');
      this.status.backgroundColor = unisolated
        ? new vscode.ThemeColor('statusBarItem.warningBackground')
        : undefined;
    }
    this.status.show();
  }

  private html(webview: vscode.Webview, media: vscode.Uri): string {
    const nonce = randomBytes(16).toString('base64');
    const script = webview.asWebviewUri(vscode.Uri.joinPath(media, 'chat.js'));
    const style = webview.asWebviewUri(vscode.Uri.joinPath(media, 'chat.css'));
    const csp = [
      "default-src 'none'",
      `style-src ${webview.cspSource}`,
      `script-src 'nonce-${nonce}'`,
    ].join('; ');
    return `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="${style.toString()}">
<title>흑곰</title>
</head>
<body>
<div id="banner" hidden></div>
<div id="problem" hidden></div>
<main id="rows" aria-live="polite"></main>
<section id="questions"></section>
<section id="approvals"></section>
<form id="composer">
<textarea id="input" rows="3" placeholder="흑곰에게 요청하기 (Enter 보내기, Shift+Enter 줄바꿈)"></textarea>
<div class="actions">
<span id="meta"></span>
<button type="button" id="cancel" hidden>취소</button>
<button type="submit" id="send">보내기</button>
</div>
</form>
<script nonce="${nonce}" src="${script.toString()}"></script>
</body>
</html>`;
  }

  testApi(): TestApi {
    return {
      start: () => this.ensureStarted(),
      send: (text) => this.send(text),
      snapshot: () => this.model.snapshot(),
      answer: (id, approved) => this.answer(id, approved),
      setMode: async (mode) => {
        await this.ensureStarted();
        await this.applyMode(mode);
        this.updateStatus();
        this.render();
      },
      answerQuestion: (id, answer) => this.answerQuestion(id, answer),
      openDiff: (target) => this.openDiff(target),
      sessionIds: async () => {
        await this.ensureStarted();
        return ((await this.client?.sessions())?.sessions ?? []).map((s) => s.id);
      },
      resume: (id) => this.resume(id),
    };
  }
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

let controller: Controller | undefined;

/** core/core.json of a platform VSIX, when its archive is there. */
function readCore(extensionPath: string): CoreInfo | undefined {
  try {
    const info = JSON.parse(
      readFileSync(join(extensionPath, 'core', 'core.json'), 'utf8'),
    ) as Partial<CoreInfo>;
    const { version, archive, sha256, platform } = info;
    if (typeof version !== 'string' || typeof archive !== 'string' || typeof sha256 !== 'string') {
      return undefined;
    }
    if (!/^[\w.-]+$/.test(archive)) return undefined;
    const core = { version, archive, sha256, ...(platform ? { platform } : {}) };
    return existsSync(join(extensionPath, 'core', archive)) ? core : undefined;
  } catch {
    return undefined;
  }
}

function realPath(file: string): string {
  try {
    return realpathSync(file);
  } catch {
    return file;
  }
}

/** `blackbear --version` of the found CLI, or undefined when it does not answer. */
function versionOf(launch: Launch): Promise<string | undefined> {
  return new Promise((resolve) => {
    execFile(
      launch.command,
      [...launch.args, '--version'],
      { timeout: 20_000, windowsHide: true },
      (err, stdout) => resolve(err ? undefined : parseVersion(String(stdout))),
    );
  });
}

/** Runs the installer next to the archive (core/install-core.ps1 or .sh) after checking its hash. */
function installCore(
  extensionPath: string,
  core: CoreInfo,
  dir: string,
): Promise<{ code: number | null; output: string }> {
  const folder = join(extensionPath, 'core');
  const archive = join(folder, core.archive);
  const sha = createHash('sha256').update(readFileSync(archive)).digest('hex');
  if (sha !== core.sha256) {
    return Promise.resolve({
      code: null,
      output: '확장에 들어 있는 흑곰 파일이 손상되었습니다(해시 불일치). 확장을 다시 설치하세요.',
    });
  }
  const windows = process.platform === 'win32';
  const command = windows ? 'powershell.exe' : 'sh';
  const args = windows
    ? [
        '-NoProfile',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        join(folder, 'install-core.ps1'),
      ].concat(['-Archive', archive, '-Dir', dir])
    : [join(folder, 'install-core.sh'), archive, dir];
  return new Promise((resolve) => {
    execFile(
      command,
      args,
      { timeout: 300_000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
      (err, stdout, stderr) => {
        const raw = (err as { code?: unknown } | null)?.code;
        const code = err ? (typeof raw === 'number' ? raw : null) : 0;
        resolve({ code, output: `${String(stdout)}${String(stderr)}` });
      },
    );
  });
}

export function activate(context: vscode.ExtensionContext): TestApi | undefined {
  const output = vscode.window.createOutputChannel('흑곰');
  const diffs = new DiffDocuments();
  const c = new Controller(context, output, diffs);
  controller = c;
  context.subscriptions.push(
    output,
    vscode.window.registerWebviewViewProvider('blackbear.chat', c),
    vscode.workspace.registerTextDocumentContentProvider(DIFF_SCHEME, diffs),
    vscode.commands.registerCommand('blackbear.resume', () => c.chooseSession()),
    vscode.commands.registerCommand('blackbear.newSession', () => c.newSession()),
    vscode.commands.registerCommand('blackbear.cancel', () => c.cancel()),
    vscode.commands.registerCommand('blackbear.setMode', () => c.chooseMode()),
    vscode.commands.registerCommand('blackbear.restart', () => c.restart()),
    vscode.commands.registerCommand('blackbear.showLog', () => output.show()),
    vscode.commands.registerCommand('blackbear.installCore', () => c.installCore()),
    // A changed executable or config file takes effect on the next start.
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('blackbear')) {
        output.appendLine('설정이 바뀌었습니다. "흑곰: 다시 시작"으로 적용하세요.');
      }
    }),
  );
  return context.extensionMode === vscode.ExtensionMode.Test ? c.testApi() : undefined;
}

export async function deactivate(): Promise<void> {
  await controller?.dispose();
}
