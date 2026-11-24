// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { DEFAULT_EFFORTS, presetEfforts } from '@blackbear/providers';
import type { EffortSpec } from '@blackbear/providers';
import type { EffortView } from '@blackbear/tui';
import type { Agent } from '@blackbear/core';
import {
  CONNECTION_NAME,
  ENDPOINT_REASON_TEXT,
  addPersonalEndpoint,
  evaluateEndpoint,
  parseEndpoint,
  isModelAllowed,
  updateUserConfigFile,
} from '@blackbear/policy';
import type { ConnectionConfig, EndpointDecision, LlmServer, UserConfig } from '@blackbear/policy';
import { OpenAICompatibleProvider } from '@blackbear/providers';
import type { ModelInfo, ToolCallingProbe } from '@blackbear/providers';
import { BlackbearError, ErrorCode, toBlackbearError } from '@blackbear/shared';
import { assertEndpointAllowed, createProvider } from '@blackbear/engine';
import type { Runtime } from '@blackbear/engine';

/**
 * Saved LLM server connections (`/server`, `blackbear server`). Adding a
 * server never widens the policy: the address must already be on the admin
 * allowlist and the model must have a profile, checked again on every use.
 * Connections live in the user config (`connections`); `provider` is the one
 * in use, so the next start picks up the last choice.
 */

export interface ConnectionView extends ConnectionConfig {
  name: string;
  current: boolean;
  /** Why the admin policy does not allow this address now, if it does not. */
  denied?: string;
}

export interface AddResult {
  name: string;
  connection: ConnectionConfig;
  models: ModelInfo[];
  /** Explanations for the person (what was detected, what to check). */
  notes: string[];
}

const PROBE_TIMEOUT_MS = 60_000;
/** Models tried for tool calling when adding a server (each try may load a model). */
const MAX_TOOL_PROBES = 3;
/** Embedding and reranking models cannot chat; they are not picked as the default. */
const EMBEDDING_MODEL = /embed|bge|rerank|e5-|gte-/i;
const LIST_TIMEOUT_MS = 10_000;

/** Which server answered, from `/models` (`owned_by`) and the port. */
export function detectServer(models: readonly ModelInfo[], url: URL): LlmServer {
  const owners = new Set(models.map((m) => m.ownedBy?.toLowerCase()));
  if (owners.has('vllm')) return 'vllm';
  if (owners.has('llamacpp')) return 'llama.cpp';
  if (owners.has('ollama') || url.port === '11434') return 'ollama';
  return 'openai-compatible';
}

/** `http://host:8000` → `http://host:8000/v1`; a path given explicitly is kept. */
export function normalizeBaseUrl(input: string): string {
  const url = new URL(input.trim());
  if (url.pathname === '/' || url.pathname === '') url.pathname = '/v1';
  return url.toString().replace(/\/+$/, '');
}

function defaultName(server: LlmServer, url: URL): string {
  const name = `${server === 'openai-compatible' ? 'server' : server.replace('.', '')}-${url.hostname}`;
  return name.replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 40);
}

export class ConnectionManager {
  constructor(
    private readonly runtime: Runtime,
    /** The running agent to switch, or null for the `blackbear server` command. */
    private readonly agent: Agent | null,
    private readonly fetchImpl?: typeof fetch,
  ) {}

  private get configPath(): string {
    return this.runtime.user.source.path;
  }

  private get saved(): Record<string, ConnectionConfig> {
    return this.runtime.config.connections;
  }

  list(): ConnectionView[] {
    const current = this.runtime.config.provider.connection;
    return Object.entries(this.saved)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, c]) => {
        const decision = evaluateEndpoint(c.baseUrl, this.runtime.policy.network);
        return {
          name,
          ...c,
          current: name === current,
          ...(decision.allowed ? {} : { denied: ENDPOINT_REASON_TEXT[decision.reason] }),
        };
      });
  }

  /** A provider for an address that is checked against the policy before every request. */
  /**
   * Adds `baseUrl` to the personal policy file and to the policy in effect now,
   * the same as the file would give at the next start.
   */
  private allowInPersonalPolicy(baseUrl: string): EndpointDecision {
    addPersonalEndpoint(this.runtime.admin.source.path, baseUrl);
    const parsed = parseEndpoint(baseUrl);
    if (parsed.ok) {
      const network = this.runtime.policy.network;
      this.runtime.policy = {
        ...this.runtime.policy,
        network: { ...network, allowedEndpoints: [...network.allowedEndpoints, parsed.endpoint] },
      };
    }
    return evaluateEndpoint(baseUrl, this.runtime.policy.network);
  }

  private probeProvider(baseUrl: string, apiKeyEnv: string | undefined): OpenAICompatibleProvider {
    const { config, io } = this.runtime;
    return new OpenAICompatibleProvider({
      baseUrl,
      model: '',
      timeoutMs: Math.max(config.provider.timeoutMs, PROBE_TIMEOUT_MS),
      stream: false,
      toolCalling: true,
      apiKey: apiKeyEnv ? io.env[apiKeyEnv] : undefined,
      guard: (url) => assertEndpointAllowed(url, this.runtime),
      ...(this.fetchImpl ? { fetch: this.fetchImpl } : {}),
    });
  }

  /**
   * Looks at the server (models, kind, context window, tool calling), saves it
   * and switches to it.
   */
  async add(
    input: string,
    options: {
      name?: string | undefined;
      apiKeyEnv?: string | undefined;
      contextTokens?: number | undefined;
      /** The model to use; omitted = chosen from the server's list. */
      model?: string | undefined;
    } = {},
    signal?: AbortSignal,
  ): Promise<AddResult> {
    let baseUrl: string;
    try {
      baseUrl = normalizeBaseUrl(input);
    } catch {
      throw new BlackbearError(ErrorCode.CliUsage, `주소 형식이 아닙니다: ${input}`);
    }
    if (options.name !== undefined && !CONNECTION_NAME.test(options.name)) {
      throw new BlackbearError(
        ErrorCode.CliUsage,
        '연결 이름은 글자·숫자·.-_ 40자 이내(공백 없음)입니다.',
      );
    }
    let decision = evaluateEndpoint(baseUrl, this.runtime.policy.network);
    // Personal mode (ADR 0033): the person's own policy takes the server they add.
    if (
      !decision.allowed &&
      decision.reason === 'not_allowlisted' &&
      this.runtime.admin.source.personal === true
    ) {
      decision = this.allowInPersonalPolicy(baseUrl);
    }
    if (!decision.allowed) {
      throw new BlackbearError(
        ErrorCode.PolicyEndpointDenied,
        `관리자 정책이 허용하지 않은 주소라 등록할 수 없습니다(${ENDPOINT_REASON_TEXT[decision.reason]}). 관리자 정책의 network.model.allow에 ${baseUrl}이(가) 있어야 합니다.`,
      );
    }
    const url = new URL(baseUrl);
    const provider = this.probeProvider(baseUrl, options.apiKeyEnv);
    const models = await provider.listModels(signal ?? AbortSignal.timeout(LIST_TIMEOUT_MS));
    const server = detectServer(models, url);
    const usable = models.filter((m) => isModelAllowed(m.id, this.runtime.policy));
    if (usable.length === 0) {
      throw new BlackbearError(
        ErrorCode.PolicyModelDenied,
        `서버의 모델 ${models.length}개 중 관리자 정책이 허용한 모델이 없습니다.`,
      );
    }
    // A model named by the person must be on the server and allowed; it is the only candidate.
    if (options.model !== undefined && !usable.some((m) => m.id === options.model)) {
      const onServer = models.some((m) => m.id === options.model);
      throw new BlackbearError(
        onServer ? ErrorCode.PolicyModelDenied : ErrorCode.CliUsage,
        onServer
          ? `관리자 정책이 허용하지 않은 모델입니다: ${options.model}`
          : `서버에 그 모델이 없습니다: ${options.model} (서버의 모델: ${usable
              .slice(0, 8)
              .map((m) => m.id)
              .join(', ')}${usable.length > 8 ? ' …' : ''})`,
      );
    }
    // A model that can call tools is worth more here than the first in the list.
    const preferred = options.model ?? this.agent?.model ?? this.runtime.config.provider.model;
    const candidates =
      options.model !== undefined
        ? usable.filter((m) => m.id === options.model)
        : [
            ...usable.filter((m) => m.id === preferred),
            ...usable.filter((m) => m.id !== preferred && !EMBEDDING_MODEL.test(m.id)),
          ].slice(0, MAX_TOOL_PROBES);
    let chosen = candidates[0] ?? (usable[0] as ModelInfo);
    let probe: ToolCallingProbe = { supported: false };
    for (const candidate of candidates) {
      const result = await provider.probeToolCalling(candidate.id, signal);
      if (candidate === candidates[0] || result.supported) {
        chosen = candidate;
        probe = result;
      }
      if (result.supported) break;
    }
    const notes = [`서버 종류: ${server} (자동 감지)`, `모델: ${chosen.id}`];
    if (usable.length > 1)
      notes.push(`다른 모델 ${usable.length - 1}개는 /model 로 고를 수 있습니다`);

    if (probe.supported) notes.push('도구 호출: 지원 (파일 읽기·수정 가능)');
    else {
      notes.push(
        `도구 호출: 지원 안 함${probe.hint ? ` - 서버 메시지: ${probe.hint}` : ''}. 대화만 가능합니다`,
      );
    }
    const contextTokens = options.contextTokens ?? chosen.contextLength;
    if (options.contextTokens !== undefined) {
      notes.push(`context: ${options.contextTokens.toLocaleString()} 토큰 (지정한 값)`);
    } else if (chosen.contextLength !== undefined) {
      notes.push(`context: ${chosen.contextLength.toLocaleString()} 토큰 (서버가 알려 줌)`);
    } else {
      notes.push(
        'context 길이를 서버가 알려 주지 않아 문자 수 기준으로 계산합니다. 정확히 하려면 /server add 입력 창의 context 토큰 수(한 줄이면 context=<토큰 수>)를 넣어 다시 등록하세요',
      );
    }

    const connection: ConnectionConfig = {
      server,
      baseUrl,
      model: chosen.id,
      toolCalling: probe.supported,
      ...(options.apiKeyEnv ? { apiKeyEnv: options.apiKeyEnv } : {}),
      ...(contextTokens !== undefined ? { contextTokens } : {}),
    };
    const name = options.name ?? defaultName(server, url);
    this.save((raw) => {
      const connections = (raw['connections'] ?? {}) as Record<string, unknown>;
      connections[name] = connection;
      raw['connections'] = connections;
    });
    this.runtime.logger.info('connection.added', {
      data: { server, toolCalling: probe.supported },
    });
    await this.use(name, signal);
    return { name, connection, models, notes };
  }

  /** Models served by a saved connection (asked fresh; the address is policy-checked). */
  async listModels(name: string, signal?: AbortSignal): Promise<ModelInfo[]> {
    const saved = this.saved[name];
    if (!saved) throw new BlackbearError(ErrorCode.CliUsage, `저장된 연결이 없습니다: ${name}`);
    return this.probeProvider(saved.baseUrl, saved.apiKeyEnv).listModels(
      signal ?? AbortSignal.timeout(LIST_TIMEOUT_MS),
    );
  }

  /** Name of the saved connection in use, if the current server is a saved one. */
  get currentName(): string | undefined {
    return this.runtime.config.provider.connection;
  }

  /**
   * Switches the running agent to a saved connection and makes it the
   * default; `model` picks one of its models instead of the saved one.
   */
  async use(name: string, signal?: AbortSignal, model?: string): Promise<ConnectionConfig> {
    const found = this.saved[name];
    if (!found) throw new BlackbearError(ErrorCode.CliUsage, `저장된 연결이 없습니다: ${name}`);
    const saved = model === undefined ? found : { ...found, model };
    let chosen = saved.model;
    if (chosen === undefined || !isModelAllowed(chosen, this.runtime.policy)) {
      const models = await this.probeProvider(saved.baseUrl, saved.apiKeyEnv).listModels(
        signal ?? AbortSignal.timeout(LIST_TIMEOUT_MS),
      );
      chosen = models.find((m) => isModelAllowed(m.id, this.runtime.policy))?.id;
      if (chosen === undefined) {
        throw new BlackbearError(
          ErrorCode.PolicyModelDenied,
          '이 서버에 정책이 허용한 모델이 없습니다.',
        );
      }
    }
    const provider: UserConfig['provider'] = {
      ...this.runtime.config.provider,
      type: 'openai-compatible',
      server: saved.server,
      connection: name,
      baseUrl: saved.baseUrl,
      model: chosen,
      toolCalling: saved.toolCalling,
    };
    delete provider.apiKeyEnv;
    delete provider.contextTokens;
    if (saved.apiKeyEnv) provider.apiKeyEnv = saved.apiKeyEnv;
    if (saved.contextTokens !== undefined) provider.contextTokens = saved.contextTokens;

    // Same checks and audit records as at start-up (endpoint, model, API key).
    const next = { ...this.runtime, config: { ...this.runtime.config, provider } };
    const setup = createProvider(next);
    this.agent?.setConnection(setup.provider, chosen, provider.contextTokens);
    this.runtime.config = next.config;
    this.save((raw) => {
      // Settings of the previous server (key, context window) do not carry over.
      const stored = Object.fromEntries(
        Object.entries((raw['provider'] ?? {}) as Record<string, unknown>).filter(
          ([key]) => key !== 'apiKeyEnv' && key !== 'contextTokens',
        ),
      );
      raw['provider'] = {
        ...stored,
        type: 'openai-compatible',
        server: saved.server,
        connection: name,
        baseUrl: saved.baseUrl,
        model: chosen,
        toolCalling: saved.toolCalling,
        ...(saved.apiKeyEnv ? { apiKeyEnv: saved.apiKeyEnv } : {}),
        ...(saved.contextTokens !== undefined ? { contextTokens: saved.contextTokens } : {}),
      };
      // The model in use becomes this connection's default too.
      const connections = raw['connections'] as Record<string, Record<string, unknown>> | undefined;
      const entry = connections?.[name];
      if (entry) entry['model'] = chosen;
    });
    this.runtime.logger.info('connection.used', { data: { server: saved.server } });
    return { ...saved, model: chosen };
  }

  remove(name: string): void {
    if (!this.saved[name])
      throw new BlackbearError(ErrorCode.CliUsage, `저장된 연결이 없습니다: ${name}`);
    this.save((raw) => {
      raw['connections'] = Object.fromEntries(
        Object.entries((raw['connections'] ?? {}) as Record<string, unknown>).filter(
          ([key]) => key !== name,
        ),
      );
      const provider = raw['provider'] as Record<string, unknown> | undefined;
      if (provider?.['connection'] === name) delete provider['connection'];
    });
  }

  /**
   * Effort levels `model` takes (`/effort`): the connection setting for that
   * model, else its "*" entry, else the preset for the model name, else the
   * common levels.
   */
  effortView(model: string): EffortView {
    const name = this.currentName ?? null;
    const saved = name === null ? undefined : this.saved[name]?.efforts;
    const own = saved?.[model] ?? saved?.['*'];
    if (own) {
      const preset = presetEfforts(model);
      return {
        model,
        connection: name,
        spec: {
          levels: [...own.levels],
          numbers: own.numbers,
          ...(preset?.note ? { note: preset.note } : {}),
        },
        source: 'connection',
      };
    }
    const preset = presetEfforts(model);
    if (preset) return { model, connection: name, spec: preset, source: 'preset' };
    return { model, connection: name, spec: DEFAULT_EFFORTS, source: 'default' };
  }

  /** Saves the effort levels of `model` with the connection in use; null removes them. */
  setEfforts(model: string, spec: Pick<EffortSpec, 'levels' | 'numbers'> | null): EffortView {
    const name = this.currentName;
    if (name === undefined || !this.saved[name]) {
      throw new BlackbearError(
        ErrorCode.CliUsage,
        '저장된 연결이 아니라 저장할 수 없습니다. /server add 로 연결을 저장하세요.',
      );
    }
    this.save((raw) => {
      const connections = (raw['connections'] ?? {}) as Record<string, Record<string, unknown>>;
      const entry = connections[name];
      if (!entry) return;
      const efforts = Object.fromEntries(
        Object.entries((entry['efforts'] ?? {}) as Record<string, unknown>).filter(
          ([key]) => key !== model,
        ),
      );
      if (spec !== null) efforts[model] = { levels: [...spec.levels], numbers: spec.numbers };
      if (Object.keys(efforts).length === 0) delete entry['efforts'];
      else entry['efforts'] = efforts;
    });
    this.runtime.logger.info('connection.efforts_saved', {
      data: {
        levels: spec?.levels.length ?? 0,
        numbers: spec?.numbers ?? false,
        reset: spec === null,
      },
    });
    return this.effortView(model);
  }

  /** `/model`: the choice becomes the default for this connection and the next start. */
  rememberModel(model: string): void {
    const current = this.runtime.config.provider.connection;
    try {
      this.save((raw) => {
        const provider = { ...((raw['provider'] ?? {}) as Record<string, unknown>), model };
        raw['provider'] = provider;
        const connections = raw['connections'] as
          Record<string, Record<string, unknown>> | undefined;
        const saved = current === undefined ? undefined : connections?.[current];
        if (saved) saved['model'] = model;
      });
    } catch (err) {
      // Not saving the default is not worth failing the switch over.
      this.runtime.logger.warn('connection.save_failed', { code: toBlackbearError(err).code });
    }
  }

  private save(change: (raw: Record<string, unknown>) => void): void {
    const config = updateUserConfigFile(this.configPath, change);
    // Keep the in-memory view in step (CLI overrides such as --model stay as they were).
    this.runtime.config = {
      ...this.runtime.config,
      connections: config.connections,
      provider: { ...this.runtime.config.provider, connection: config.provider.connection },
    };
    if (config.provider.connection === undefined) delete this.runtime.config.provider.connection;
  }
}
