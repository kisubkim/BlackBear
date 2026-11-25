// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import type { Agent } from '@blackbear/core';
import {
  AGENT_MODES,
  DEFAULT_RETENTION_DAYS,
  DEFAULT_TURN_TIMEOUT_MS,
  HARD_MAX_ITERATIONS,
  ISOLATION_LABEL,
  MODE_LABEL,
  formatEndpoint,
  resolvePolicy,
  setPersonalUpdates,
  updateUserConfigFile,
} from '@blackbear/policy';
import type { AgentMode, UserConfig } from '@blackbear/policy';
import { BlackbearError, ErrorCode } from '@blackbear/shared';
import type { ConfigPort, ConfigSetting, TableRow } from '@blackbear/tui';
import type { Runtime } from '@blackbear/engine';
import { policyLines } from './commands/show.js';

const MAX_TIMEOUT_MINUTES = 60;

/** A model-call limit for display; null = none. */
const limitText = (limit: number | null): string => (limit === null ? '제한 없음' : `${limit}회`);

const minutes = (ms: number): string =>
  ms % 60_000 === 0 ? `${ms / 60_000}분` : `${Math.round(ms / 1000)}초`;

function refuse(message: string): never {
  throw new BlackbearError(ErrorCode.ConfigInvalid, message);
}

/** A whole number within [min, max], or a clear refusal. */
function wholeNumber(value: string, min: number, max: number, what: string): number {
  const n = Number(value);
  if (!/^\d+$/.test(value) || !Number.isInteger(n) || n < min || n > max) {
    refuse(`${what}은(는) ${min}~${max} 사이의 정수여야 합니다(받은 값: ${value}).`);
  }
  return n;
}

const UPDATE_TEXT: Readonly<Record<string, string>> = {
  auto: '자동 설치',
  notify: '알림만',
  quiet: '알리지 않음(확인은 계속)',
  off: '끔',
};

/** What the person chose for updates: auto (as the admin set), notify or quiet. */
function myUpdateChoice(config: UserConfig): 'auto' | 'notify' | 'quiet' {
  if (!config.updates.notify) return 'quiet';
  return config.updates.mode === 'notify' ? 'notify' : 'auto';
}

/**
 * Updates (ADR 0032): under a company policy the person may lower automatic
 * installs to notices or hide the notices (checks go on); in personal mode
 * (ADR 0033) they decide checks themselves in their own policy.
 */
function updateSetting(runtime: Runtime): ConfigSetting {
  const { policy, config, admin } = runtime;
  const u = policy.updates;
  if (admin.source.personal === true) {
    const own = admin.policy?.updates;
    const mode = own?.mode ?? 'off';
    return {
      key: 'update',
      label: '업데이트(개인 모드)',
      mine: `${UPDATE_TEXT[mode] ?? mode}${own?.source ? ` · 미러 ${own.source}` : ''}`,
      admin: '개인 정책에서 사용자가 정함',
      effective: u.mode === 'off' ? '끔' : `${UPDATE_TEXT[u.mode]} · ${u.source ?? '?'}`,
      applies: '다음 실행부터',
      values: 'off | notify [미러 주소] | auto(공개 키가 개인 정책에 있을 때)',
      input: {
        value: mode,
        choices: (['off', 'notify', 'auto'] as const).map((m) => ({
          value: m,
          label: UPDATE_TEXT[m] ?? m,
        })),
      },
    };
  }
  const choice = myUpdateChoice(config);
  const adminText =
    u.mode === 'off' && config.updates.mode !== 'notify'
      ? '꺼짐(관리자 정책)'
      : `관리자: ${admin.policy?.updates.mode === 'notify' ? '알림만' : '자동 설치'} · 사용자는 알림만으로 낮추거나 알림을 끌 수 있음`;
  return {
    key: 'update',
    label: '프로그램 업데이트',
    mine: UPDATE_TEXT[choice] ?? choice,
    admin: adminText,
    effective: u.mode === 'off' ? '꺼짐' : `${UPDATE_TEXT[u.mode]}${u.notify ? '' : ', 알림 숨김'}`,
    applies: '다음 실행부터',
    values: 'auto | notify | quiet | default',
    input: {
      value: choice,
      choices: (['auto', 'notify', 'quiet'] as const).map((m) => ({
        value: m,
        label: UPDATE_TEXT[m] ?? m,
      })),
    },
  };
}

/**
 * The settings `/config` (and `blackbear config show`) lists: what the user
 * set, what the admin policy allows, and the value in effect.
 */
export function configSettings(runtime: Runtime, agent?: Agent): ConfigSetting[] {
  const { policy, config } = runtime;
  const limits = policy.agent;
  const timeoutMs = agent?.turnTimeoutMs ?? config.agent.turnTimeoutMs;
  return [
    {
      key: 'iterations',
      label: '모델 호출 한도(한 요청)',
      mine: limits.userMaxIterations === undefined ? '설정 안 함' : `${limits.userMaxIterations}회`,
      admin:
        limits.adminMaxIterations === null
          ? '제한 없음(같은 동작 반복·연속 실패만 확인)'
          : `${limits.adminMaxIterations}회까지${limits.askToContinue ? ', 한도에서 계속할지 물음' : ', 한도에서 멈춤'}`,
      effective: limitText(agent ? agent.maxIterations : limits.maxIterations),
      applies: '바로 적용',
      values: `1~${limits.adminMaxIterations ?? HARD_MAX_ITERATIONS} | default`,
      input: {
        value: limits.userMaxIterations === undefined ? '' : String(limits.userMaxIterations),
      },
    },
    {
      key: 'timeout',
      label: '한 요청의 시간 제한',
      mine:
        config.agent.turnTimeoutMs === DEFAULT_TURN_TIMEOUT_MS
          ? `기본(${minutes(DEFAULT_TURN_TIMEOUT_MS)})`
          : minutes(config.agent.turnTimeoutMs),
      admin: `제한 없음(최대 ${MAX_TIMEOUT_MINUTES}분)`,
      effective: minutes(timeoutMs),
      applies: '바로 적용',
      values: `1~${MAX_TIMEOUT_MINUTES}(분) | default`,
      input: {
        // Whole minutes, as `/config timeout <분>` takes them; the default shows empty.
        value:
          config.agent.turnTimeoutMs === DEFAULT_TURN_TIMEOUT_MS
            ? ''
            : String(Math.max(1, Math.round(config.agent.turnTimeoutMs / 60_000))),
      },
    },
    {
      key: 'mode',
      label: '시작 모드',
      mine: MODE_LABEL[config.agent.mode],
      admin: `고를 수 있는 모드: ${policy.modes.map((m) => MODE_LABEL[m]).join(', ')}`,
      effective: agent ? `지금 ${MODE_LABEL[agent.mode]}` : MODE_LABEL[config.agent.mode],
      applies: '다음 실행부터(지금 모드는 /mode, Shift+Tab)',
      values: `${policy.modes.join(' | ')} | default`,
      input: {
        value: policy.modes.includes(config.agent.mode) ? config.agent.mode : 'manual',
        choices: policy.modes.map((m) => ({ value: m, label: MODE_LABEL[m] })),
      },
    },
    updateSetting(runtime),
    {
      key: 'retention',
      label: '대화 보관 기간',
      mine: `${config.session.retentionDays}일`,
      admin: policy.session.persistence
        ? `최대 ${policy.session.maxRetentionDays}일`
        : '대화 저장 안 함(관리자 정책)',
      effective: policy.session.persistence ? `${policy.session.retentionDays}일` : '저장 안 함',
      applies: '다음 실행부터',
      values: `1~${policy.session.maxRetentionDays}(일) | default`,
      input: {
        value:
          config.session.retentionDays === DEFAULT_RETENTION_DAYS
            ? ''
            : String(config.session.retentionDays),
      },
    },
  ];
}

const CATEGORY_TEXT: Readonly<Record<string, string>> = {
  read: '읽기',
  write: '파일 쓰기',
  commit: '커밋',
  execute: '명령 실행',
  network: '웹',
};
const RULE_TEXT: Readonly<Record<string, string>> = {
  allow: '모드대로',
  ask: '항상 승인',
  deny: '금지',
};

/** What only the admin decides, for `/config` and `blackbear config show`. */
export function adminRows(runtime: Runtime): TableRow[] {
  const { policy } = runtime;
  const e = policy.execution;
  const rules = Object.entries(policy.approval)
    .map(([category, rule]) => `${CATEGORY_TEXT[category] ?? category} ${RULE_TEXT[rule] ?? rule}`)
    .join(' · ');
  return [
    {
      label: '관리자 정책',
      value: `${policy.sources.admin.path} (${policy.sources.admin.status === 'loaded' ? '적용' : '없음 - 기본 거부'})`,
    },
    {
      label: '허용 서버',
      value: policy.network.allowedEndpoints.map(formatEndpoint).join('\n') || '(없음 - 모두 거부)',
    },
    {
      label: '모델',
      value:
        policy.models.allowed === null
          ? '목록 밖 모델도 허용("*" 프로필)'
          : policy.models.allowed.join(', ') || '(없음)',
    },
    { label: '도구', value: policy.tools.allowed.join(', ') || '(없음)' },
    { label: '승인 규칙', value: rules },
    {
      label: '명령 실행',
      value:
        e.shell === 'enabled'
          ? `켜짐 · ${e.isolation ? ISOLATION_LABEL[e.isolation] : '쓸 수 있는 실행 위치 없음'}`
          : '꺼짐',
    },
    { label: '웹 검색', value: policy.web.search ? '쓸 수 있음(/search on)' : '없음' },
    {
      label: '모델 호출 한도',
      value:
        policy.agent.adminMaxIterations === null
          ? '제한 없음(같은 동작 반복·연속 실패만 확인)'
          : `${policy.agent.adminMaxIterations}회, 한도에서 ${policy.agent.askToContinue ? '계속할지 물음' : '멈춤'}`,
    },
    {
      label: '하위 에이전트',
      value: policy.tools.allowed.includes('delegate_tasks')
        ? `읽기 전용, 최대 ${policy.agent.subagents.maxParallel}개 동시 · 작업 ${policy.agent.subagents.maxTasks}개 · 작업당 ${policy.agent.subagents.maxIterations}회`
        : '쓰지 않음',
    },
    {
      label: '백그라운드 작업',
      value:
        policy.agent.tasks.maxParallel === 0
          ? '쓰지 않음'
          : `/task, 최대 ${policy.agent.tasks.maxParallel}개 동시`,
    },
    {
      label: 'MCP 서버',
      value:
        policy.mcp.servers.map((s) => `${s.name} · ${s.url} (${s.category})`).join('\n') || '없음',
    },
  ];
}

/** Applies a changed user config to the running session where it can take effect at once. */
function apply(runtime: Runtime, agent: Agent, saved: UserConfig): void {
  runtime.config = {
    ...runtime.config,
    agent: { ...runtime.config.agent, ...saved.agent, mode: runtime.config.agent.mode },
    session: saved.session,
  };
  const resolved = resolvePolicy({
    admin: runtime.admin,
    user: { source: runtime.user.source, config: runtime.config },
  });
  runtime.policy = {
    ...runtime.policy,
    agent: resolved.agent,
    models: resolved.models,
    session: resolved.session,
  };
  agent.applyLimits(runtime.policy, runtime.config.agent.turnTimeoutMs);
}

/** Saves one user setting after checking it against the admin policy. */
export function setConfig(runtime: Runtime, agent: Agent, key: string, value: string): string {
  const { policy } = runtime;
  const reset = value === 'default';
  const save = (change: (agent: Record<string, unknown>, raw: Record<string, unknown>) => void) =>
    updateUserConfigFile(runtime.user.source.path, (raw) => {
      const section = { ...((raw['agent'] ?? {}) as Record<string, unknown>) };
      change(section, raw);
      raw['agent'] = section;
    });
  switch (key) {
    case 'iterations': {
      const n = reset
        ? undefined
        : wholeNumber(
            value,
            1,
            policy.agent.adminMaxIterations ?? HARD_MAX_ITERATIONS,
            '모델 호출 한도',
          );
      const saved = save((a) => {
        if (n === undefined) delete a['maxIterations'];
        else a['maxIterations'] = n;
      });
      if (n === undefined) delete runtime.config.agent.maxIterations;
      apply(runtime, agent, saved);
      runtime.logger.info('config.changed', { data: { key, reset } });
      return n === undefined
        ? `모델 호출 한도: 내 설정을 지웠습니다. 지금 ${limitText(agent.maxIterations)}.`
        : `모델 호출 한도를 ${n}회로 정했습니다(바로 적용, 지금 ${limitText(agent.maxIterations)}).`;
    }
    case 'timeout': {
      const ms = reset
        ? DEFAULT_TURN_TIMEOUT_MS
        : wholeNumber(value, 1, MAX_TIMEOUT_MINUTES, '시간 제한(분)') * 60_000;
      const saved = save((a) => {
        if (reset) delete a['turnTimeoutMs'];
        else a['turnTimeoutMs'] = ms;
      });
      apply(runtime, agent, saved);
      runtime.logger.info('config.changed', { data: { key, reset } });
      return `한 요청의 시간 제한을 ${minutes(ms)}으로 정했습니다(바로 적용).`;
    }
    case 'mode': {
      let mode: AgentMode | undefined;
      if (!reset) {
        if (!(AGENT_MODES as readonly string[]).includes(value)) {
          refuse(`알 수 없는 모드입니다: ${value} (${AGENT_MODES.join(', ')})`);
        }
        mode = value as AgentMode;
        if (!policy.modes.includes(mode)) {
          refuse(
            `관리자 정책이 허용하지 않은 모드입니다: ${MODE_LABEL[mode]} (허용: ${policy.modes.map((m) => MODE_LABEL[m]).join(', ')})`,
          );
        }
      }
      save((a) => {
        if (mode === undefined) delete a['mode'];
        else a['mode'] = mode;
        // Older files kept the approval mode apart; it is part of the mode now (ADR 0007).
        delete a['approvalMode'];
      });
      runtime.logger.info('config.changed', { data: { key, reset } });
      return `다음 실행부터 ${mode ? MODE_LABEL[mode] : '기본(수동)'} 모드로 시작합니다. 지금 모드는 /mode 로 바꿉니다.`;
    }
    case 'retention': {
      if (!policy.session.persistence) refuse('관리자 정책이 대화를 저장하지 않게 했습니다.');
      const days = reset
        ? DEFAULT_RETENTION_DAYS
        : wholeNumber(value, 1, policy.session.maxRetentionDays, '보관 기간(일)');
      const saved = save((_a, raw) => {
        const session = { ...((raw['session'] ?? {}) as Record<string, unknown>) };
        if (reset) delete session['retentionDays'];
        else session['retentionDays'] = days;
        raw['session'] = session;
      });
      apply(runtime, agent, saved);
      runtime.logger.info('config.changed', { data: { key, reset } });
      return `대화 보관 기간을 ${Math.min(days, policy.session.maxRetentionDays)}일로 정했습니다(다음 실행 때 오래된 대화를 지움).`;
    }
    case 'update':
      return setUpdate(runtime, value);
    default:
      return refuse(
        `바꿀 수 없는 항목입니다: ${key} (바꿀 수 있는 것: iterations, timeout, mode, update, retention)`,
      );
  }
}

/** `/config update ...`: saved for the next start. */
function setUpdate(runtime: Runtime, value: string): string {
  const [choice = '', source] = value.trim().split(/\s+/);
  if (runtime.admin.source.personal === true) {
    if (choice !== 'off' && choice !== 'notify' && choice !== 'auto') {
      refuse(
        `개인 모드의 업데이트는 off, notify [미러 주소], auto 중 하나입니다(받은 값: ${value}).`,
      );
    }
    if (source !== undefined && !/^https?:\/\//i.test(source)) {
      refuse(`미러 주소는 http(s) 주소여야 합니다: ${source}`);
    }
    if (choice !== 'off' && source === undefined && !runtime.admin.policy?.updates.source) {
      refuse('미러 주소가 필요합니다: /config update notify https://<미러 폴더>');
    }
    try {
      setPersonalUpdates(runtime.admin.source.path, { mode: choice, source });
    } catch (error) {
      refuse(error instanceof Error ? error.message : String(error));
    }
    runtime.logger.info('config.changed', { data: { key: 'update', personal: true } });
    return `개인 정책의 업데이트를 ${UPDATE_TEXT[choice] ?? choice}${source ? `(미러 ${source})` : ''}으로 정했습니다. 다음 실행부터 적용됩니다.`;
  }
  if (!['auto', 'notify', 'quiet', 'default'].includes(choice) || source !== undefined) {
    refuse(`업데이트는 auto, notify, quiet, default 중 하나입니다(받은 값: ${value}).`);
  }
  updateUserConfigFile(runtime.user.source.path, (raw) => {
    const updates = { ...((raw['updates'] ?? {}) as Record<string, unknown>) };
    delete updates['mode'];
    delete updates['notify'];
    if (choice === 'notify') updates['mode'] = 'notify';
    if (choice === 'quiet') {
      updates['mode'] = 'notify';
      updates['notify'] = false;
    }
    raw['updates'] = updates;
  });
  runtime.logger.info('config.changed', { data: { key: 'update', reset: choice === 'default' } });
  const shown = choice === 'default' ? 'auto' : choice;
  return `프로그램 업데이트를 ${UPDATE_TEXT[shown] ?? shown}으로 정했습니다(관리자 정책보다 넓어지지 않음). 다음 실행부터 적용됩니다.`;
}

export function createConfigPort(runtime: Runtime, agent: Agent): ConfigPort {
  return {
    settings: () => configSettings(runtime, agent),
    adminRows: () => adminRows(runtime),
    set: (key, value) => setConfig(runtime, agent, key, value),
    policyText: () => policyLines(runtime).join('\n'),
    paths: () => ({ user: runtime.user.source.path, admin: runtime.policy.sources.admin.path }),
  };
}
