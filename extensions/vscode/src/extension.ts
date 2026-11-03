// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import * as vscode from 'vscode';
import { ChatModel } from './chat.js';
import type { Snapshot } from './chat.js';
import { BlackbearClient } from './client.js';
import { locateBlackbear, serveArgs } from './locate.js';
import { MODE_DESCRIPTIONS, MODE_LABELS, isUnisolated } from './protocol.js';
import type { ApprovalRequest, InitializeResult } from './protocol.js';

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
  | { type: 'command'; command: 'newSession' | 'setMode' | 'restart' | 'showLog' };

/** Programmatic access for the extension's own integration test (test mode only). */
export interface TestApi {
  start(): Promise<void>;
  send(text: string): Promise<void>;
  snapshot(): Snapshot;
  answer(id: string, approved: boolean): void;
  /** Same request as the mode picker, without the picker. */
  setMode(mode: string): Promise<void>;
}

class Controller implements vscode.WebviewViewProvider {
  private readonly model = new ChatModel();
  private client: BlackbearClient | undefined;
  private starting: Promise<void> | undefined;
  private view: vscode.WebviewView | undefined;
  private renderTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly status: vscode.StatusBarItem;

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly output: vscode.OutputChannel,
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
    const located = locateBlackbear({
      configured: config.get<string>('path', ''),
      pathEnv: process.env['PATH'] ?? process.env['Path'] ?? '',
      platform: process.platform,
      exists: existsSync,
    });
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
    if (info.resumedMessages > 0) {
      this.model.addNotice(`이전 대화(메시지 ${info.resumedMessages}개)를 이어서 진행합니다.`);
    }
    this.updateStatus();
    this.render();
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
      this.model.state = await this.client.setMode(picked.mode);
      if (this.model.state.mode !== picked.mode) {
        void vscode.window.showInformationMessage(
          `관리자 정책에 따라 ${MODE_LABELS[this.model.state.mode] ?? this.model.state.mode} 모드로 정해졌습니다.`,
        );
      }
    } catch (err) {
      void vscode.window.showErrorMessage(errorText(err));
    }
    this.updateStatus();
    this.render();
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
        if (this.client) this.model.state = await this.client.setMode(mode);
        this.updateStatus();
        this.render();
      },
    };
  }
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

let controller: Controller | undefined;

export function activate(context: vscode.ExtensionContext): TestApi | undefined {
  const output = vscode.window.createOutputChannel('흑곰');
  const c = new Controller(context, output);
  controller = c;
  context.subscriptions.push(
    output,
    vscode.window.registerWebviewViewProvider('blackbear.chat', c),
    vscode.commands.registerCommand('blackbear.newSession', () => c.newSession()),
    vscode.commands.registerCommand('blackbear.cancel', () => c.cancel()),
    vscode.commands.registerCommand('blackbear.setMode', () => c.chooseMode()),
    vscode.commands.registerCommand('blackbear.restart', () => c.restart()),
    vscode.commands.registerCommand('blackbear.showLog', () => output.show()),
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
