// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { remotePolicyConfig } from '@blackbear/policy';
import { refreshRemotePolicy, remoteResultText, remoteTimesText } from '@blackbear/engine';
import { checkForUpdate, installKind, selfUpdating } from '../update.js';
import { checkText, updateContext } from './update.js';
import { existsSync, readdirSync } from 'node:fs';
import { isBlackbearError, toBlackbearError } from '@blackbear/shared';
import { SessionStore } from '@blackbear/session';
import { OtlpHttpExporter, verifyAuditChain } from '@blackbear/telemetry';
import { signatureText, trustText } from '../policy-text.js';
import { sessionDbPath } from '@blackbear/engine';
import { cliVersion } from '../io.js';
import type { BlackbearError } from '@blackbear/shared';
import { ExitCode } from '../io.js';
import type { Io } from '@blackbear/engine';
import { createProvider, loadRuntime, otlpHeaders } from '@blackbear/engine';
import type { Runtime, RuntimeDeps } from '@blackbear/engine';
import type { GlobalOptions } from '../args.js';
import { SensitivePathMatcher, personalModeBlocked, policyRisks } from '@blackbear/policy';
import type { LlmServer } from '@blackbear/policy';
import { McpManager, createExecRunner, searchServiceLabel } from '@blackbear/tools';

type Status = 'OK' | 'WARN' | 'FAIL' | 'SKIP';

interface Check {
  status: Status;
  name: string;
  detail: string;
}

const MIN_NODE: readonly [number, number] = [22, 13];
const CONNECT_TIMEOUT_MS = 5_000;

/** What each server needs for tool calling (provider.server). */
const TOOL_CALLING_HINT: Record<LlmServer, string> = {
  vllm: 'vLLM은 --enable-auto-tool-choice --tool-call-parser <모델에 맞는 파서>로 실행해야 함',
  ollama: '모델에 tools 기능이 있어야 함(ollama show <모델>의 Capabilities)',
  'llama.cpp': 'llama-server는 --jinja로 실행해야 함',
  'openai-compatible': '서버가 OpenAI tools 형식을 지원해야 함',
};

function nodeVersionOk(version: string): boolean {
  const [major = 0, minor = 0] = version.split('.').map(Number);
  return major > MIN_NODE[0] || (major === MIN_NODE[0] && minor >= MIN_NODE[1]);
}

/** Terminal column width: Hangul and other wide characters take two columns. */
function displayWidth(text: string): number {
  let width = 0;
  for (const ch of text)
    width += /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\uff00-\uff60]/.test(ch) ? 2 : 1;
  return width;
}

function pad(text: string, width: number): string {
  return text + ' '.repeat(Math.max(0, width - displayWidth(text)));
}

function describe(error: BlackbearError): string {
  return `[${error.code}] ${error.message}`;
}

export async function doctor(
  options: GlobalOptions,
  io: Io,
  deps: RuntimeDeps = {},
): Promise<number> {
  const checks: Check[] = [];
  const add = (status: Status, name: string, detail: string): void => {
    checks.push({ status, name, detail });
  };

  const nodeVersion = process.versions.node;
  add(
    nodeVersionOk(nodeVersion) ? 'OK' : 'FAIL',
    'Node.js',
    `v${nodeVersion} (필요: >=${MIN_NODE.join('.')})`,
  );

  // The policy server is always asked here (ADR 0016), so doctor shows what it says now.
  const remote = await refreshRemotePolicy(io, deps, true);
  if (remote && !(remote.ok === false && remote.reason === 'not_configured')) {
    add(remote.ok ? 'OK' : 'WARN', '정책 서버 받기', remoteResultText(remote));
  }

  let runtime: Runtime | undefined;
  try {
    runtime = loadRuntime(options, io, { version: cliVersion(), ...deps });
  } catch (err) {
    add('FAIL', '사용자 설정', describe(toBlackbearError(err)));
  }

  if (runtime) {
    await runtimeChecks(runtime, deps, add);
    await storageChecks(runtime, add);
    await outboundChecks(runtime, deps, add);
  }

  const width = Math.max(...checks.map((c) => displayWidth(c.name)));
  if (options.json) {
    io.stdout.write(`${JSON.stringify({ checks }, null, 2)}\n`);
  } else {
    for (const c of checks)
      io.stdout.write(`[${c.status.padEnd(4)}] ${pad(c.name, width)}  ${c.detail}\n`);
  }
  const failed = checks.filter((c) => c.status === 'FAIL').length;
  const warned = checks.filter((c) => c.status === 'WARN').length;
  if (!options.json) io.stdout.write(`\n실패 ${failed}건, 경고 ${warned}건\n`);
  return failed > 0 ? ExitCode.Failure : ExitCode.Ok;
}

/** Session database and log files (ADR 0011). Nothing is created or deleted here. */
async function storageChecks(
  runtime: Runtime,
  add: (status: Status, name: string, detail: string) => void,
): Promise<void> {
  const { policy } = runtime;
  if (!policy.session.persistence) {
    add('OK', '세션 DB', '저장 안 함 (관리자 정책 session.persistence)');
  } else {
    const path = sessionDbPath(runtime);
    if (!existsSync(path)) {
      add('OK', '세션 DB', `${path} (아직 없음, 첫 대화를 저장할 때 만듦)`);
    } else {
      try {
        const store = await SessionStore.open({ path, cwd: runtime.io.cwd });
        try {
          const c = store.check();
          add(
            c.ok ? 'OK' : 'FAIL',
            '세션 DB',
            `${path} - 세션 ${c.sessions}개 · 메시지 ${c.messages}개 · 보존 ${policy.session.retentionDays}일${c.ok ? '' : ' · 무결성 검사 실패'}`,
          );
        } finally {
          store.close();
        }
      } catch (err) {
        add('FAIL', '세션 DB', describe(toBlackbearError(err)));
      }
    }
  }
  let files = 0;
  try {
    files = readdirSync(runtime.logDir).filter((n) => /^blackbear-.*\.log$/.test(n)).length;
  } catch {
    // No folder yet: nothing has been logged.
  }
  const mb = Math.round(policy.logging.maxFileBytes / 1024 / 1024);
  add(
    'OK',
    '로그',
    `${runtime.logFile} - 파일 ${files}개 · 보존 ${policy.logging.retentionDays}일 · 파일당 최대 ${mb}MB`,
  );
}

/**
 * Services Blackbear itself talks to besides the model server: the telemetry
 * collector (an empty export, no data) and the search server (its /config
 * page; no search terms are sent).
 */
async function outboundChecks(
  runtime: Runtime,
  deps: RuntimeDeps,
  add: (status: Status, name: string, detail: string) => void,
): Promise<void> {
  const { policy } = runtime;
  const fetchImpl = deps.fetch ?? fetch;
  const otlp = policy.telemetry.otlp;
  if (!otlp) {
    add(
      'OK',
      '텔레메트리',
      '보내지 않음 (관리자 정책에 telemetry.otlp 없음 또는 사용자 설정으로 끔)',
    );
  } else {
    const { headers, missing } = otlpHeaders(otlp, runtime.io.env);
    if (missing.length > 0)
      add('WARN', '수집기 인증', `환경 변수가 비어 있습니다: ${missing.join(', ')}`);
    const result = await new OtlpHttpExporter({
      tracesUrl: otlp.tracesUrl,
      metricsUrl: otlp.metricsUrl,
      headers,
      serviceVersion: cliVersion(),
      fetch: fetchImpl,
    }).probe(AbortSignal.timeout(otlp.timeoutMs));
    add(
      result.ok ? 'OK' : 'FAIL',
      '텔레메트리 수집기',
      result.ok
        ? `${otlp.endpoint} 연결됨 (이름·수·시간만 보냄)`
        : `${otlp.endpoint} - ${result.status ? `HTTP ${result.status}` : result.error === 'timeout' ? '시간 초과' : '연결 실패'}`,
    );
  }
  // Update checks (ADR 0015): the mirror is asked only when the admin turned checks on.
  if (policy.updates.mode === 'off') {
    const reason = updatesOffReason(runtime);
    // Off because this PC's key file predates the mirror address: something to fix.
    add(reason.includes('policy-signing.json에 미러 주소') ? 'WARN' : 'OK', '업데이트', reason);
  } else {
    const u = policy.updates;
    add(
      'OK',
      '업데이트 설정',
      `${u.mode === 'auto' ? '자동 설치' : '알림만'} · 미러 ${u.source ?? '?'} · ${u.keys.length > 0 ? `서명 확인(키 ${u.keys.map((k) => k.kid).join(', ')})` : '체크섬만'} · ${u.checkIntervalHours}시간마다${u.version ? ` · ${u.version}까지` : ''}`,
    );
    const install = installKind(process.argv[1] ?? '', process.platform);
    add(
      selfUpdating(install) || u.mode !== 'auto' ? 'OK' : 'WARN',
      '설치 방식',
      selfUpdating(install)
        ? `${install.kind === 'msi-user' ? '사용자 설치(MSI)' : '사용자 설치'}(${install.dir}) - ${u.mode === 'auto' ? '새 버전을 흑곰을 시작할 때(쓰는 중에 나오면 끝낼 때) 설치' : '알림만'}`
        : install.kind === 'managed'
          ? `PC 전체 설치(MSI 등, ${install.dir}) - 스스로 설치하지 않고 새 버전을 알리기만 함. 새 MSI를 배포하거나 사용자 설치로 옮기세요(docs/DEPLOYMENT_GUIDE.md)`
          : '저장소에서 실행 중(개발) - 설치하지 않음',
    );
    const check = await checkForUpdate(updateContext(runtime, { fetch: fetchImpl }));
    add(
      check.status === 'error' || check.listMissing ? 'WARN' : 'OK',
      '업데이트',
      checkText(check, cliVersion()),
    );
  }
  // MCP servers (ADR 0035, 0037): the same connection a session makes; stdio processes end here.
  if (policy.mcp.servers.length > 0) {
    const mcp = new McpManager(policy.mcp.servers, {
      env: runtime.io.env,
      version: cliVersion(),
      fetch: fetchImpl,
    });
    try {
      for (const s of await mcp.connectAll(null)) {
        const where = s.kind === 'stdio' ? `이 PC의 프로그램(격리 없음) ${s.url}` : s.url;
        add(
          s.error ? 'WARN' : 'OK',
          `MCP ${s.name}`,
          s.error
            ? `${where} - ${s.error}`
            : `${where} - 도구 ${s.tools.length}개${s.resources ? ' · 자료' : ''}${s.prompts ? ' · 프롬프트' : ''}`,
        );
      }
    } finally {
      mcp.close();
    }
  }
  const search = policy.web.search;
  if (!search) {
    add('OK', '웹 검색', '관리자 정책에 없음 (web.search)');
    return;
  }
  // Hosted services are not called (that would send a query); only their key is checked.
  for (const service of [search, ...search.fallbacks]) {
    const label = searchServiceLabel(service);
    if (service.provider !== 'searxng') {
      const key = service.apiKeyEnv ? runtime.io.env[service.apiKeyEnv] : undefined;
      add(
        key ? 'OK' : 'WARN',
        '웹 검색',
        key
          ? `${label} - API 키 있음 (${service.apiKeyEnv ?? ''})`
          : `${label} - 환경 변수 ${service.apiKeyEnv ?? ''}가 비어 있음`,
      );
      continue;
    }
    try {
      const response = await fetchImpl(`${service.url}/config`, {
        signal: AbortSignal.timeout(CONNECT_TIMEOUT_MS),
        redirect: 'error',
      });
      const body: unknown = response.ok ? await response.json().catch(() => null) : null;
      if (body && typeof body === 'object') add('OK', '웹 검색', `${label} 연결됨`);
      else
        add(
          'WARN',
          '웹 검색',
          `${label} - ${response.ok ? 'JSON 응답이 아님' : `HTTP ${response.status}`}`,
        );
    } catch {
      add('WARN', '웹 검색', `${label}에 연결할 수 없습니다 (다음 검색 서비스가 있으면 그것을 씀)`);
    }
  }
}

async function runtimeChecks(
  runtime: Runtime,
  deps: RuntimeDeps,
  add: (status: Status, name: string, detail: string) => void,
): Promise<void> {
  const { admin, user, policy, config } = runtime;

  if (admin.source.status === 'loaded') {
    add(
      'OK',
      '관리자 정책',
      `${admin.source.path}${admin.source.override ? ' (개발용 오버라이드)' : ''}${admin.source.personal ? ' (개인 모드: 사용자가 정한 정책, 책임은 사용자에게)' : ''}`,
    );
  } else if (admin.source.status === 'absent') {
    add(
      'WARN',
      '관리자 정책',
      `없음 (${admin.source.path}) - 기본 거부: 모든 엔드포인트·도구 차단${personalModeBlocked(admin.source.path) === null ? '. 회사 밖에서 혼자 쓰는 PC라면 blackbear personal on' : ''}`,
    );
  } else {
    add(
      'FAIL',
      '관리자 정책',
      `유효하지 않음 (${admin.source.path}) - 기본 거부로 동작. ${admin.issues.map((i) => `${i.path}: ${i.message}`).join('; ')}`,
    );
  }
  // A personal policy is the person's own file on purpose (ADR 0033).
  if (admin.trust && admin.source.personal !== true) {
    add(
      admin.trust.level === 'managed' ? 'OK' : 'WARN',
      '정책 위치 권한',
      trustText(admin).replaceAll('\n', ' '),
    );
  }
  if (admin.source.status === 'loaded') {
    const sig = signatureText(admin);
    add(sig.warn ? 'WARN' : 'OK', '정책 서명', sig.text);
  }
  // Policy server (ADR 0016): where from and when; the fetch itself ran at start.
  const remote = remotePolicyConfig({
    env: runtime.io.env,
    ...(deps.systemPolicyPath === undefined ? {} : { systemPath: deps.systemPolicyPath }),
  });
  if (remote?.remote) {
    add(
      'OK',
      '정책 서버',
      `${new URL(remote.remote.url).host} · ${remote.remote.refreshMinutes}분마다 · ${remoteTimesText(runtime.io.env)}`,
    );
  }
  const chain = verifyAuditChain(runtime.logDir);
  add(
    chain.breaks.length === 0 ? 'OK' : 'FAIL',
    '감사 로그 체인',
    chain.breaks.length === 0
      ? `이상 없음 (감사 기록 ${chain.records}개)`
      : `이상 ${chain.breaks.length}건 - blackbear audit verify 로 위치 확인`,
  );
  if (admin.overrideIgnored)
    add('WARN', '정책 오버라이드', '시스템 정책이 있어 BLACKBEAR_ADMIN_POLICY를 무시했습니다');

  add(
    'OK',
    '사용자 설정',
    `${user.source.path} (${user.source.status === 'absent' ? '없음, 기본값 사용' : '로드됨'})`,
  );
  for (const note of policy.notes) {
    if (note.kind.startsWith('user_')) add('WARN', '정책 참고', `${note.kind}: ${note.detail}`);
  }
  add('OK', '비신뢰 도구', '비활성화 (고정)');
  const execution = runtime.policy.execution;
  const runner = createExecRunner(execution, {
    files: new SensitivePathMatcher(runtime.policy.files.deny),
  });
  if (execution.shell !== 'enabled') add('OK', '명령 실행', '꺼짐 (관리자 정책 execution.shell)');
  else if (!runner)
    add('WARN', '명령 실행', '켜져 있지만 이 PC에서 쓸 수 있는 실행 위치가 없습니다');
  else {
    const probe = await runner.probe();
    if (!probe.ok) add('FAIL', '명령 실행', `${runner.label}: ${probe.reason}`);
    else if (runner.level === 'L0')
      add('WARN', '명령 실행', `${runner.label} - 격리 없이 실행됩니다`);
    else add('OK', '명령 실행', `${runner.label} - ${probe.detail}`);
  }
  for (const risk of policyRisks(runtime.policy)) add('WARN', '위험한 조합', risk.text);

  if (config.provider.type === 'mock') {
    add('OK', '프로바이더', 'mock (네트워크 없음)');
    return;
  }

  let setup: ReturnType<typeof createProvider>;
  try {
    setup = createProvider(runtime, deps, false);
  } catch (err) {
    add('FAIL', '프로바이더', describe(toBlackbearError(err)));
    add('SKIP', '서버 연결', '프로바이더 설정 실패로 건너뜀');
    return;
  }
  add('OK', '엔드포인트 정책', `${config.provider.baseUrl} 허용됨`);
  if (setup.model) add('OK', '모델 정책', `${setup.model} 허용됨`);
  else add('WARN', '모델', 'provider.model이 설정되지 않았습니다');
  if (setup.apiKeyMissing)
    add('WARN', 'API 키', `환경 변수 ${config.provider.apiKeyEnv}가 비어 있습니다`);
  const toolHint = TOOL_CALLING_HINT[config.provider.server];
  if (config.provider.toolCalling) add('OK', '도구 호출', `켜짐 - ${toolHint}`);
  else {
    add(
      'WARN',
      '도구 호출',
      `꺼져 있어 모델이 파일을 읽거나 고칠 수 없습니다. ${toolHint} 후 provider.toolCalling: true`,
    );
  }

  try {
    const models = await setup.provider.listModels(AbortSignal.timeout(CONNECT_TIMEOUT_MS));
    add('OK', '서버 연결', `${setup.provider.label} - 모델 ${models.length}개`);
    if (setup.model && !models.some((m) => m.id === setup.model)) {
      add('WARN', '모델 확인', `${setup.model}이(가) 서버 모델 목록에 없습니다`);
    }
  } catch (err) {
    const error = isBlackbearError(err) ? err : toBlackbearError(err);
    add('FAIL', '서버 연결', describe(error));
  }
}

/** Why update checks are off, with what to do about it (ADR 0028). */
export function updatesOffReason(runtime: Runtime): string {
  const { admin } = runtime;
  if (admin.source.status !== 'loaded') return '확인하지 않음 (관리자 정책이 없음)';
  if (admin.policy?.updates.mode === 'off') return '확인하지 않음 (관리자 정책 updates.mode: off)';
  if (!admin.source.signed) {
    return '확인하지 않음 (서명되지 않은 정책: 미러 주소를 정책의 updates.source로 직접 적으세요)';
  }
  if (!admin.signingUpdates) {
    return '확인하지 않음 - 이 PC의 policy-signing.json에 미러 주소(updates.source)가 없습니다. prepare-policy로 만든 새 policy-signing.json을 다시 설치하세요(한 줄 설치를 BLACKBEAR_POLICY_ONLY=1로, 또는 install-policy). 정책 서버에서 받는 것은 policy.json뿐이라 policy pull로는 바뀌지 않습니다';
  }
  return '확인하지 않음 (관리자 정책 updates)';
}
