// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { isBlackbearError, toBlackbearError } from '@blackbear/shared';
import type { BlackbearError } from '@blackbear/shared';
import { ExitCode } from '../io.js';
import type { Io } from '../io.js';
import { createProvider, loadRuntime } from '../runtime.js';
import type { Runtime, RuntimeDeps } from '../runtime.js';
import type { GlobalOptions } from '../args.js';
import { SensitivePathMatcher } from '@blackbear/policy';
import type { LlmServer } from '@blackbear/policy';
import { createExecRunner } from '@blackbear/tools';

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

  let runtime: Runtime | undefined;
  try {
    runtime = loadRuntime(options, io, deps);
  } catch (err) {
    add('FAIL', '사용자 설정', describe(toBlackbearError(err)));
  }

  if (runtime) {
    await runtimeChecks(runtime, deps, add);
    add('OK', '로그 파일', runtime.logFile);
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
      `${admin.source.path}${admin.source.override ? ' (개발용 오버라이드)' : ''}`,
    );
  } else if (admin.source.status === 'absent') {
    add(
      'WARN',
      '관리자 정책',
      `없음 (${admin.source.path}) - 기본 거부: 모든 엔드포인트·도구 차단`,
    );
  } else {
    add(
      'FAIL',
      '관리자 정책',
      `유효하지 않음 (${admin.source.path}) - 기본 거부로 동작. ${admin.issues.map((i) => `${i.path}: ${i.message}`).join('; ')}`,
    );
  }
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
