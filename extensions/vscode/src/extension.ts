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
import {
  NO_SERVER_MODEL,
  checkEnvName,
  checkServerUrl,
  checkSettingValue,
  configRows,
  mcpRows,
  modelRows,
  policyDocument,
  skillPrompt,
  skillRows,
  usageDocument,
  wantsPersonalMode,
} from './settings.js';
import type { PickRow } from './settings.js';
import { applyHunks } from './patch.js';
import { MODE_DESCRIPTIONS, MODE_LABELS, isUnisolated } from './protocol.js';
import type {
  ApprovalRequest,
  ChangePreview,
  ConfigEntry,
  McpServer,
  SkillEntry,
  InitializeResult,
  QuestionAnswer,
  ServerState,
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
  | {
      type: 'command';
      command:
        'newSession' | 'setMode' | 'restart' | 'showLog' | 'resume' | 'chooseModel' | 'addServer';
    };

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

/** Read-only documents Blackbear shows (the effective policy, ADR 0042 stage 2). */
export const INFO_SCHEME = 'blackbear-info';

class InfoDocuments implements vscode.TextDocumentContentProvider {
  private readonly texts = new Map<string, string>();
  private readonly changed = new vscode.EventEmitter<vscode.Uri>();
  readonly onDidChange = this.changed.event;

  show(name: string, text: string): vscode.Uri {
    const uri = vscode.Uri.from({ scheme: INFO_SCHEME, path: `/${name}` });
    this.texts.set(uri.path, text);
    this.changed.fire(uri);
    return uri;
  }

  provideTextDocumentContent(uri: vscode.Uri): string {
    return this.texts.get(uri.path) ?? '';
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
  /** The model in use; click to change server or model (ADR 0042). */
  private readonly modelStatus: vscode.StatusBarItem;
  /** How the CLI was started, for `personal on`. */
  private launch: Launch | undefined;
  private configFile = '';
  private features: readonly string[] = [];
  /** The next start offers the shipped CLI even when the person said no before. */
  private forceCore = false;

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly output: vscode.OutputChannel,
    private readonly diffs: DiffDocuments,
    private readonly info: InfoDocuments,
  ) {
    this.status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50);
    this.status.command = 'blackbear.setMode';
    this.modelStatus = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 49);
    this.modelStatus.command = 'blackbear.chooseModel';
    context.subscriptions.push(this.status, this.modelStatus);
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
    this.launch = located.launch;
    this.configFile = config.get<string>('configFile', '');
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
    if (info.model === NO_SERVER_MODEL && this.features.includes('settings')) {
      void vscode.window
        .showInformationMessage(
          '흑곰에 연결된 LLM 서버가 없습니다. 서버를 추가할까요?',
          '서버 추가',
          '서버·모델 고르기',
        )
        .then((answer) =>
          answer === '서버 추가' ? this.addServer() : answer ? this.chooseModel() : undefined,
        );
    }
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

  // ---- Servers and models (ADR 0042) ----

  /** The connected Blackbear, when it takes server and model settings. */
  private async settingsClient(): Promise<BlackbearClient | undefined> {
    await this.ensureStarted();
    if (!this.client) return undefined;
    if (!this.features.includes('settings')) {
      void vscode.window.showWarningMessage(
        '설치된 흑곰이 VS Code의 서버·모델 설정을 지원하지 않습니다. "흑곰: 흑곰 CLI 설치/업데이트"로 업데이트하거나 터미널에서 /server, /model을 쓰세요.',
      );
      return undefined;
    }
    return this.client;
  }

  private applyState(result: ServerState): void {
    const { model, mode, modes, exec, sessionId } = result;
    this.model.state = { model, mode, modes, exec, sessionId };
    this.updateStatus();
    this.render();
  }

  /** "흑곰: 서버·모델 바꾸기": models of every saved server, then server actions. */
  async chooseModel(): Promise<void> {
    const client = await this.settingsClient();
    if (!client) return;
    let rows: PickRow[];
    try {
      const [models, servers] = await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Window, title: '흑곰: 서버의 모델 목록 받는 중' },
        () => Promise.all([client.models(), client.servers()]),
      );
      rows = modelRows(models.models, servers.servers);
    } catch (err) {
      void vscode.window.showErrorMessage(errorText(err));
      return;
    }
    const items = rows.map((row) =>
      row.action.kind === 'separator' && row.description === undefined
        ? { label: row.label, kind: vscode.QuickPickItemKind.Separator, row }
        : { label: row.label, description: row.description ?? '', row },
    );
    const picked = await vscode.window.showQuickPick(items, {
      title: '흑곰 서버·모델 (관리자 정책이 허용한 모델만 쓸 수 있습니다)',
      placeHolder: '모델을 고르거나 서버를 추가하세요',
      matchOnDescription: true,
    });
    if (!picked) return;
    const action = picked.row.action;
    if (action.kind === 'add') return this.addServer();
    if (action.kind === 'remove') return this.removeServer();
    if (action.kind !== 'model') return;
    if (!action.allowed) {
      void vscode.window.showWarningMessage(`관리자 정책이 허용하지 않은 모델입니다: ${action.id}`);
      return;
    }
    try {
      const result = await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: `흑곰: ${action.id}(으)로 바꾸는 중…`,
        },
        () => client.setModel(action.id, action.connection),
      );
      this.applyState(result);
      this.model.addNotice(
        result.pending?.model
          ? `지금 응답이 끝나면 모델이 ${result.pending.model}(으)로 바뀝니다${action.connection ? ` (서버 ${action.connection})` : ''}.`
          : `모델을 ${result.model}(으)로 바꿨습니다${action.connection ? ` (서버 ${action.connection})` : ''}. 다음 시작에도 이 모델을 씁니다.`,
      );
      this.render();
    } catch (err) {
      void vscode.window.showErrorMessage(errorText(err));
    }
  }

  /** "흑곰: 서버 추가": address, then the API key's environment variable (optional). */
  async addServer(prefill?: { url: string; apiKeyEnv: string }): Promise<void> {
    const client = await this.settingsClient();
    if (!client) return;
    const url =
      prefill?.url ??
      (await vscode.window.showInputBox({
        title: '흑곰: 서버 추가 (1/2) 주소',
        prompt:
          'OpenAI 호환 LLM 서버 주소. 관리자 정책이 허용한 주소만 등록됩니다(개인 모드는 여기서 허용 목록에 더함).',
        placeHolder: 'http://127.0.0.1:11434/v1 (Ollama) · http://<서버>:8000/v1 (vLLM)',
        ignoreFocusOut: true,
        validateInput: checkServerUrl,
      }));
    if (!url) return;
    const apiKeyEnv =
      prefill?.apiKeyEnv ??
      (await vscode.window.showInputBox({
        title: '흑곰: 서버 추가 (2/2) API 키',
        prompt:
          '서버에 API 키가 필요하면 그 키를 담은 환경 변수 이름을 넣습니다(키 값은 넣지 않음). 필요 없으면 비워 두고 Enter.',
        placeHolder: '예: VLLM_API_KEY',
        ignoreFocusOut: true,
        validateInput: checkEnvName,
      }));
    if (apiKeyEnv === undefined) return;
    try {
      const added = await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title:
            '흑곰: 서버 확인 중… 모델 목록과 도구 호출을 확인합니다(모델을 처음 올리면 1분쯤 걸릴 수 있음)',
        },
        () =>
          client.addServer({
            url: url.trim(),
            ...(apiKeyEnv.trim() !== '' ? { apiKeyEnv: apiKeyEnv.trim() } : {}),
          }),
      );
      this.applyState(added);
      this.model.addNotice(
        `서버 ${added.name}을(를) 추가하고 바꿨습니다. ${added.notes.join(' · ')}`,
      );
      this.render();
      void vscode.window.showInformationMessage(
        `흑곰: 서버 ${added.name} 추가, 모델 ${added.model}`,
      );
    } catch (err) {
      if (wantsPersonalMode(err)) return this.offerPersonalMode(err, url.trim(), apiKeyEnv.trim());
      void vscode.window.showErrorMessage(errorText(err));
    }
  }

  /**
   * A PC without any policy refuses every server: offers personal mode
   * (ADR 0033), restarts, and adds the same server again.
   */
  private async offerPersonalMode(err: unknown, url: string, apiKeyEnv: string): Promise<void> {
    const yes = '개인 모드 켜기';
    const answer = await vscode.window.showWarningMessage(
      '이 PC에는 회사 정책이 없어 모든 서버가 막혀 있습니다. 개인 모드를 켤까요?',
      {
        modal: true,
        detail: `${errorText(err)}\n\n개인 모드에서는 이 PC의 정책을 사용자가 정하고, 그 책임도 사용자에게 있습니다. 켜면 흑곰을 다시 시작하고 이 서버(${url})를 다시 추가합니다. 회사 PC라면 켜지 말고 관리자에게 문의하세요.`,
      },
      yes,
    );
    if (answer !== yes || !this.launch) return;
    const result = await runCli(this.launch, this.configFile, ['personal', 'on']);
    this.output.append(result.output);
    if (result.code !== 0) {
      void vscode.window.showErrorMessage(`개인 모드를 켜지 못했습니다: ${result.output.trim()}`);
      return;
    }
    await this.restart();
    if (this.client) await this.addServer({ url, apiKeyEnv });
  }

  // ---- My settings and the policy (ADR 0042 stage 2) ----

  /** "흑곰: 내 설정": /config as a list; a pick changes that setting. */
  async openSettings(): Promise<void> {
    const client = await this.settingsClient();
    if (!client) return;
    let view;
    try {
      view = await client.config();
    } catch (err) {
      void vscode.window.showErrorMessage(errorText(err));
      return;
    }
    const items = configRows(view.settings).map((row) =>
      row.action.kind === 'separator'
        ? { label: row.label, kind: vscode.QuickPickItemKind.Separator, row }
        : { label: row.label, description: row.description ?? '', detail: row.detail ?? '', row },
    );
    const picked = await vscode.window.showQuickPick(items, {
      title: '흑곰 내 설정 (터미널의 /config와 같음)',
      placeHolder: '바꿀 설정을 고르세요',
      matchOnDescription: true,
      matchOnDetail: true,
    });
    if (!picked) return;
    const action = picked.row.action;
    if (action.kind === 'servers') return this.chooseModel();
    if (action.kind === 'skills') return this.openSkills();
    if (action.kind === 'mcp') return this.openMcp();
    if (action.kind === 'usage') return this.showUsage();
    if (action.kind === 'policy') return this.showPolicy();
    if (action.kind === 'file') {
      await vscode.window.showTextDocument(vscode.Uri.file(view.paths.user));
      return;
    }
    if (action.kind !== 'setting') return;
    const value = await this.askSetting(action.entry);
    if (value === undefined) return;
    try {
      const result = await client.setConfig(action.entry.key, value);
      this.applyState(result);
      this.model.addNotice(result.message);
      this.render();
      void vscode.window.showInformationMessage(result.message);
    } catch (err) {
      void vscode.window.showErrorMessage(errorText(err));
    }
  }

  /** The new value of one setting: its choices, or typed; "default" removes mine. */
  private async askSetting(entry: ConfigEntry): Promise<string | undefined> {
    const choices = entry.input?.choices;
    if (choices && choices.length > 0) {
      const picked = await vscode.window.showQuickPick(
        [
          ...choices.map((c) => ({
            label: `${c.value === entry.input?.value ? '$(check) ' : ''}${c.label}`,
            description: c.value,
            value: c.value,
          })),
          { label: '$(discard) 기본값으로', description: '내 설정을 지움', value: 'default' },
        ],
        { title: `흑곰: ${entry.label}`, placeHolder: `관리자: ${entry.admin} · ${entry.applies}` },
      );
      return picked?.value;
    }
    const typed = await vscode.window.showInputBox({
      title: `흑곰: ${entry.label}`,
      prompt: `값: ${entry.values}. 관리자: ${entry.admin}. ${entry.applies}. 비우거나 default 면 내 설정을 지웁니다.`,
      value: entry.input?.value ?? '',
      ignoreFocusOut: true,
      validateInput: checkSettingValue,
    });
    if (typed === undefined) return undefined;
    return typed.trim() === '' ? 'default' : typed.trim();
  }

  /** "흑곰: 적용 중인 정책 보기": a read-only document. */
  async showPolicy(): Promise<void> {
    const client = await this.settingsClient();
    if (!client) return;
    try {
      const policy = await client.policy();
      const uri = this.info.show('적용 중인 정책.md', policyDocument(policy));
      const doc = await vscode.workspace.openTextDocument(uri);
      await vscode.languages.setTextDocumentLanguage(doc, 'markdown');
      await vscode.window.showTextDocument(doc, { preview: true });
    } catch (err) {
      void vscode.window.showErrorMessage(errorText(err));
    }
  }

  // ---- Skills, MCP servers and usage (ADR 0042 stage 3) ----

  /** The connected Blackbear, when it has the skill and MCP panels. */
  private async panelsClient(): Promise<BlackbearClient | undefined> {
    await this.ensureStarted();
    if (!this.client) return undefined;
    if (!this.features.includes('panels')) {
      void vscode.window.showWarningMessage(
        '설치된 흑곰이 이 기능을 지원하지 않습니다. "흑곰: 흑곰 CLI 설치/업데이트"로 업데이트하거나 터미널의 /skill, /mcp를 쓰세요.',
      );
      return undefined;
    }
    return this.client;
  }

  /** Puts text into the chat input to look over before sending. */
  private async fillInput(text: string): Promise<void> {
    await vscode.commands.executeCommand('blackbear.chat.focus');
    void this.view?.webview.postMessage({ type: 'fill', text });
  }

  /** "흑곰: 스킬": the skills the model can read; a pick offers a request or (for mine) updates. */
  async openSkills(): Promise<void> {
    const client = await this.panelsClient();
    if (!client) return;
    let skills: SkillEntry[];
    try {
      skills = (await client.skills()).skills;
    } catch (err) {
      void vscode.window.showErrorMessage(errorText(err));
      return;
    }
    const items = skillRows(skills).map((row) =>
      row.action.kind === 'separator'
        ? { label: row.label, kind: vscode.QuickPickItemKind.Separator, row }
        : { label: row.label, description: row.description ?? '', detail: row.detail ?? '', row },
    );
    const picked = await vscode.window.showQuickPick(items, {
      title: '흑곰 스킬 (회사·내·프로젝트 스킬, 관리자 정책 skills.sources)',
      placeHolder: '스킬을 골라 요청하거나 주소에서 받으세요',
      matchOnDescription: true,
      matchOnDetail: true,
    });
    if (!picked) return;
    const action = picked.row.action;
    if (action.kind === 'add') return this.addSkill();
    if (action.kind === 'updateAll') return this.updateSkills(client);
    if (action.kind !== 'skill') return;
    const skill = action.skill;
    const choices = [
      { label: '$(comment) 이 스킬로 요청하기…', id: 'ask' },
      ...(skill.url
        ? [
            { label: '$(sync) 다시 받기', description: skill.url, id: 'update' },
            { label: '$(trash) 지우기', description: '내 스킬 폴더에서', id: 'remove' },
          ]
        : []),
    ];
    const next = await vscode.window.showQuickPick(choices, {
      title: `흑곰 스킬: ${skill.name}`,
      placeHolder: skill.description,
    });
    if (!next) return;
    if (next.id === 'ask') {
      if (this.model.busy) {
        void vscode.window.showWarningMessage('응답이 끝난 뒤에 요청할 수 있습니다.');
        return;
      }
      const request = await vscode.window.showInputBox({
        title: `흑곰: ${skill.name} 스킬로 요청`,
        prompt: '무엇을 할지 적으세요. 비워 두면 이 스킬로 할 수 있는 일을 먼저 알려 줍니다.',
        ignoreFocusOut: true,
      });
      if (request === undefined) return;
      await vscode.commands.executeCommand('blackbear.chat.focus');
      await this.send(skillPrompt(skill.name, request));
      return;
    }
    if (next.id === 'update') return this.updateSkills(client, skill.name);
    const ok = await vscode.window.showWarningMessage(
      `스킬 ${skill.name}을(를) 지울까요?`,
      {
        modal: true,
        detail: `내 스킬 폴더에서 지웁니다. 주소(${skill.url ?? ''})에서 다시 받을 수 있습니다.`,
      },
      '지우기',
    );
    if (ok !== '지우기') return;
    try {
      await client.skillRemove(skill.name);
      this.model.addNotice(`스킬을 지웠습니다: ${skill.name}`);
      this.render();
    } catch (err) {
      void vscode.window.showErrorMessage(errorText(err));
    }
  }

  private async updateSkills(client: BlackbearClient, name?: string): Promise<void> {
    if (this.model.busy) {
      void vscode.window.showWarningMessage('응답이 끝난 뒤에 스킬을 다시 받을 수 있습니다.');
      return;
    }
    try {
      const result = await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: '흑곰: 스킬을 다시 받는 중…' },
        () => client.skillUpdate(name),
      );
      const text = (result.lines ?? []).join(' · ') || '바뀐 스킬이 없습니다.';
      this.model.addNotice(`스킬 다시 받기: ${text}`);
      this.render();
      void vscode.window.showInformationMessage(`흑곰: ${text}`);
    } catch (err) {
      void vscode.window.showErrorMessage(errorText(err));
    }
  }

  /** "흑곰: 주소에서 스킬 받기": shows what the address holds, then puts it in place on a yes. */
  async addSkill(): Promise<void> {
    const client = await this.panelsClient();
    if (!client) return;
    if (this.model.busy) {
      void vscode.window.showWarningMessage('응답이 끝난 뒤에 스킬을 받을 수 있습니다.');
      return;
    }
    const url = await vscode.window.showInputBox({
      title: '흑곰: 주소에서 스킬 받기',
      prompt: 'SKILL.md 파일 또는 스킬 zip의 http(s) 주소. 넣기 전에 내용을 먼저 보여 줍니다.',
      placeHolder: 'https://.../SKILL.md',
      ignoreFocusOut: true,
      validateInput: checkServerUrl,
    });
    if (!url) return;
    let preview;
    try {
      preview = await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: '흑곰: 스킬을 받아 확인하는 중…' },
        () => client.skillPreview(url.trim()),
      );
    } catch (err) {
      void vscode.window.showErrorMessage(errorText(err));
      return;
    }
    const list = preview.skills
      .map((s) => `• ${s.name}: ${s.description} (파일 ${s.files}개)`)
      .join('\n');
    if (preview.conflicts.length > 0) {
      void vscode.window.showWarningMessage(`같은 이름의 스킬이 이미 있어 넣지 않습니다`, {
        modal: true,
        detail: `${list}\n\n이미 있는 스킬(직접 만들었거나 다른 주소): ${preview.conflicts.join(', ')}`,
      });
      return;
    }
    const yes = '넣기';
    const answer = await vscode.window.showWarningMessage(
      `이 주소에 스킬 ${preview.skills.length}개가 있습니다. 내 스킬 폴더에 넣을까요?`,
      {
        modal: true,
        detail: `${list}\n\n스킬은 모델이 따르는 지시문입니다. 믿을 수 있는 곳의 것만 넣으세요.`,
      },
      yes,
    );
    if (answer !== yes) return;
    try {
      const result = await client.skillAdd(url.trim());
      const names = (result.added ?? []).join(', ');
      this.model.addNotice(`내 스킬 폴더에 넣었습니다: ${names}`);
      this.render();
      void vscode.window.showInformationMessage(`흑곰: 스킬을 넣었습니다: ${names}`);
    } catch (err) {
      void vscode.window.showErrorMessage(errorText(err));
    }
  }

  /** "흑곰: MCP 서버": servers of the admin policy; a pick reconnects or uses one of its prompts. */
  async openMcp(): Promise<void> {
    const client = await this.panelsClient();
    if (!client) return;
    let servers: McpServer[];
    try {
      servers = (await client.mcp()).servers;
    } catch (err) {
      void vscode.window.showErrorMessage(errorText(err));
      return;
    }
    const items = mcpRows(servers).map((row) =>
      row.action.kind === 'separator'
        ? { label: row.label, kind: vscode.QuickPickItemKind.Separator, row }
        : { label: row.label, description: row.description ?? '', detail: row.detail ?? '', row },
    );
    const picked = await vscode.window.showQuickPick(items, {
      title: '흑곰 MCP 서버 (관리자 정책이 정한 서버만)',
      placeHolder: servers.length === 0 ? '관리자 정책에 MCP 서버가 없습니다' : '서버를 고르세요',
      matchOnDescription: true,
    });
    if (!picked) return;
    const action = picked.row.action;
    if (action.kind === 'reconnectAll') return this.reconnectMcp(client);
    if (action.kind !== 'server') return;
    const server = action.server;
    const choices = [
      ...(server.prompts && !server.error
        ? [{ label: '$(comment) 서버의 프롬프트 쓰기…', id: 'prompt' }]
        : []),
      { label: '$(refresh) 다시 연결', id: 'reconnect' },
      ...(server.tools.length > 0
        ? [{ label: '$(tools) 도구 목록', description: server.tools.join(', '), id: 'tools' }]
        : []),
    ];
    const next = await vscode.window.showQuickPick(choices, { title: `흑곰 MCP: ${server.name}` });
    if (!next) return;
    if (next.id === 'reconnect') return this.reconnectMcp(client, server.name);
    if (next.id === 'tools') {
      void vscode.window.showInformationMessage(`${server.name} 도구: ${server.tools.join(', ')}`, {
        modal: true,
        detail:
          '모델이 mcp__<서버>__<도구> 이름으로 부릅니다. 승인은 모드와 관리자 정책을 따릅니다.',
      });
      return;
    }
    return this.useMcpPrompt(client, server.name);
  }

  private async reconnectMcp(client: BlackbearClient, name?: string): Promise<void> {
    if (this.model.busy) {
      void vscode.window.showWarningMessage('응답이 끝난 뒤에 다시 연결할 수 있습니다.');
      return;
    }
    try {
      const result = await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: '흑곰: MCP 서버에 다시 연결하는 중…',
        },
        () => client.mcpReconnect(name),
      );
      const failed = result.servers.filter((s) => s.error && (!name || s.name === name));
      const text =
        failed.length === 0
          ? `연결했습니다${name ? `: ${name}` : ''}`
          : `연결하지 못했습니다: ${failed.map((s) => `${s.name}(${s.error ?? ''})`).join(', ')}`;
      this.model.addNotice(`MCP ${text}`);
      this.render();
      void (failed.length === 0
        ? vscode.window.showInformationMessage(`흑곰 MCP: ${text}`)
        : vscode.window.showWarningMessage(`흑곰 MCP: ${text}`));
    } catch (err) {
      void vscode.window.showErrorMessage(errorText(err));
    }
  }

  /** A prompt of the server: its arguments one by one, the text into the input to look over. */
  private async useMcpPrompt(client: BlackbearClient, server: string): Promise<void> {
    let prompts;
    try {
      const listed = await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Window, title: '흑곰: MCP 프롬프트 목록 받는 중' },
        () => client.mcpPrompts(server),
      );
      const entry = listed.servers.find((s) => s.server === server);
      if (entry?.error) throw new Error(entry.error);
      prompts = entry?.prompts ?? [];
    } catch (err) {
      void vscode.window.showErrorMessage(errorText(err));
      return;
    }
    if (prompts.length === 0) {
      void vscode.window.showInformationMessage(`${server}에 프롬프트가 없습니다.`);
      return;
    }
    const picked = await vscode.window.showQuickPick(
      prompts.map((p) => ({ label: p.name, description: p.description, prompt: p })),
      { title: `흑곰 MCP 프롬프트: ${server}` },
    );
    if (!picked) return;
    const args: Record<string, string> = {};
    for (const arg of picked.prompt.arguments) {
      const value = await vscode.window.showInputBox({
        title: `${picked.prompt.name}: ${arg.name}${arg.required ? '' : ' (선택)'}`,
        prompt: arg.description,
        ignoreFocusOut: true,
        validateInput: (v) =>
          arg.required && v.trim() === '' ? '꼭 넣어야 하는 값입니다.' : undefined,
      });
      if (value === undefined) return;
      if (value.trim() !== '') args[arg.name] = value.trim();
    }
    try {
      const result = await client.mcpPrompt(server, picked.prompt.name, args);
      await this.fillInput(result.text);
      void vscode.window.showInformationMessage(
        'MCP 서버가 준 프롬프트를 입력 칸에 넣었습니다. 내용을 확인하고 보내세요.',
      );
    } catch (err) {
      void vscode.window.showErrorMessage(errorText(err));
    }
  }

  /** "흑곰: 사용 현황": the terminal's /status as a read-only document. */
  async showUsage(): Promise<void> {
    const client = await this.settingsClient();
    if (!client) return;
    try {
      const usage = await client.usage();
      this.applyState(usage);
      const uri = this.info.show('사용 현황.md', usageDocument(usage));
      const doc = await vscode.workspace.openTextDocument(uri);
      await vscode.languages.setTextDocumentLanguage(doc, 'markdown');
      await vscode.window.showTextDocument(doc, { preview: true });
    } catch (err) {
      void vscode.window.showErrorMessage(errorText(err));
    }
  }

  /** "흑곰: 서버 지우기": a saved server other than the one in use. */
  async removeServer(): Promise<void> {
    const client = await this.settingsClient();
    if (!client) return;
    let servers;
    try {
      servers = (await client.servers()).servers.filter((s) => !s.current);
    } catch (err) {
      void vscode.window.showErrorMessage(errorText(err));
      return;
    }
    if (servers.length === 0) {
      void vscode.window.showInformationMessage(
        '지울 수 있는 서버가 없습니다(사용 중인 서버는 지울 수 없음).',
      );
      return;
    }
    const picked = await vscode.window.showQuickPick(
      servers.map((s) => ({
        label: s.name,
        description: s.baseUrl,
        detail: s.model ? `모델 ${s.model}` : '',
        name: s.name,
      })),
      { title: '흑곰: 지울 서버 (사용 중인 서버는 목록에 없습니다)' },
    );
    if (!picked) return;
    const ok = await vscode.window.showWarningMessage(
      `서버 ${picked.name}을(를) 지울까요?`,
      { modal: true, detail: '저장된 연결만 지웁니다. 서버 자체와 정책은 그대로입니다.' },
      '지우기',
    );
    if (ok !== '지우기') return;
    try {
      this.applyState(await client.removeServer(picked.name));
      this.model.addNotice(`서버 ${picked.name}을(를) 지웠습니다.`);
      this.render();
    } catch (err) {
      void vscode.window.showErrorMessage(errorText(err));
    }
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
      const held = this.model.state?.pending?.mode;
      if (held) {
        this.model.addNotice(`지금 응답이 끝나면 ${MODE_LABELS[held] ?? held} 모드로 바뀝니다.`);
      } else if (this.model.state?.mode !== picked.mode) {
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
    if (state) {
      this.modelStatus.text = `$(server) ${state.model}${state.pending?.model ? ` → ${state.pending.model}` : ''}`;
      this.modelStatus.tooltip = '흑곰 모델. 클릭하면 서버·모델을 바꾸거나 서버를 추가합니다.';
      this.modelStatus.show();
    } else {
      this.modelStatus.hide();
    }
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
<span id="meta" role="button" tabindex="0" title="클릭하면 서버·모델을 바꿉니다"></span>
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

/** Runs a CLI subcommand of the found Blackbear (e.g. `personal on`) with the extension's config file. */
function runCli(
  launch: Launch,
  configFile: string,
  args: string[],
): Promise<{ code: number | null; output: string }> {
  const config = configFile.trim() !== '' ? ['-c', configFile.trim()] : [];
  return new Promise((resolve) => {
    execFile(
      launch.command,
      [...launch.args, ...args, ...config],
      { timeout: 60_000, windowsHide: true },
      (err, stdout, stderr) => {
        const raw = (err as { code?: unknown } | null)?.code;
        const code = err ? (typeof raw === 'number' ? raw : null) : 0;
        resolve({ code, output: `${String(stdout)}${String(stderr)}` });
      },
    );
  });
}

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
  const info = new InfoDocuments();
  const c = new Controller(context, output, diffs, info);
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
    vscode.commands.registerCommand('blackbear.chooseModel', () => c.chooseModel()),
    vscode.commands.registerCommand('blackbear.addServer', () => c.addServer()),
    vscode.commands.registerCommand('blackbear.removeServer', () => c.removeServer()),
    vscode.commands.registerCommand('blackbear.settings', () => c.openSettings()),
    vscode.commands.registerCommand('blackbear.showPolicy', () => c.showPolicy()),
    vscode.commands.registerCommand('blackbear.skills', () => c.openSkills()),
    vscode.commands.registerCommand('blackbear.addSkill', () => c.addSkill()),
    vscode.commands.registerCommand('blackbear.mcp', () => c.openMcp()),
    vscode.commands.registerCommand('blackbear.usage', () => c.showUsage()),
    vscode.workspace.registerTextDocumentContentProvider(INFO_SCHEME, info),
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
