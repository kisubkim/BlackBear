// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { join } from 'node:path';
import {
  REMOTE_FAILURE_TEXT,
  fetchRemotePolicy,
  readSeen,
  remotePolicyConfig,
  remotePolicyDue,
  remotePolicyTimes,
  userHomeDir,
} from '@blackbear/policy';
import type { RemoteFetchResult } from '@blackbear/policy';
import type { Io } from './io.js';

/** Copy of the policy server's last good answer (ADR 0016). */
export function remoteCachePath(env: Io['env']): string {
  return join(userHomeDir(env), 'policy-remote.json');
}

export function policyStatePath(env: Io['env']): string {
  return join(userHomeDir(env), 'policy-state.json');
}

/**
 * Asks the policy server when `policy-signing.json` names one and the last
 * attempt is older than its interval (or `force`). Waits at most a few seconds;
 * the loader then picks the newer valid policy of the file and the copy.
 */
export async function refreshRemotePolicy(
  io: Io,
  deps: { systemPolicyPath?: string; fetch?: typeof fetch },
  force = false,
): Promise<RemoteFetchResult | null> {
  const location = {
    env: io.env,
    ...(deps.systemPolicyPath === undefined ? {} : { systemPath: deps.systemPolicyPath }),
  };
  const config = remotePolicyConfig(location);
  if (!config) return force ? { ok: false, reason: 'not_configured' } : null;
  const cachePath = remoteCachePath(io.env);
  if (!force && !remotePolicyDue(config, cachePath)) return null;
  return fetchRemotePolicy({
    config,
    cachePath,
    seen: readSeen(policyStatePath(io.env)),
    ...(deps.fetch ? { fetch: deps.fetch } : {}),
  });
}

/** One line on a fetch, for `policy pull` and doctor. */
export function remoteResultText(result: RemoteFetchResult): string {
  if (result.ok) {
    return `정책 서버에서 정책 버전 ${result.policyVersion}(키 ${result.kid})을 받아 확인했습니다${result.changed ? '' : ' (바뀐 것 없음)'}.`;
  }
  const status = result.status === undefined ? '' : ` (HTTP ${result.status})`;
  return `${REMOTE_FAILURE_TEXT[result.reason]}${status}. 가진 사본이나 정책 폴더의 파일을 씁니다.`;
}

/** Last attempt and last success, for doctor and /status. */
export function remoteTimesText(env: Io['env']): string {
  const { attemptedAt, fetchedAt } = remotePolicyTimes(remoteCachePath(env));
  const at = (iso: string | undefined): string =>
    iso ? new Date(iso).toLocaleString('ko-KR') : '없음';
  return `마지막 확인 ${at(attemptedAt)} · 마지막으로 받음 ${at(fetchedAt)}`;
}
