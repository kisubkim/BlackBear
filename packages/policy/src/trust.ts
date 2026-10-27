// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { statSync } from 'node:fs';
import { dirname } from 'node:path';

/**
 * Whether the admin policy can be trusted to be the admin's (ADR 0012): only
 * administrators may change the file and its folder. When a user could have
 * written it, the policy is still applied (it is all there is) but shown as
 * "unmanaged": it gives no security guarantee.
 */
export type TrustLevel = 'managed' | 'unmanaged' | 'unchecked';

export interface PolicyTrust {
  level: TrustLevel;
  /** Why it is not managed (or could not be checked); empty when managed. */
  reasons: string[];
}

/** Checks the files and the folders holding them; injected per platform. */
export type TrustCheck = (paths: readonly string[]) => PolicyTrust;

/** Linux and macOS: owned by root and not writable by group or others. */
export function posixTrust(paths: readonly string[]): PolicyTrust {
  const reasons: string[] = [];
  const targets = [...new Set(paths.flatMap((p) => [p, dirname(p)]))];
  for (const target of targets) {
    try {
      const st = statSync(target);
      if (st.uid !== 0) reasons.push(`${target}: root 소유가 아님(uid ${st.uid})`);
      if ((st.mode & 0o022) !== 0)
        reasons.push(`${target}: 그룹·다른 사용자가 쓸 수 있음(${(st.mode & 0o777).toString(8)})`);
    } catch {
      reasons.push(`${target}: 상태를 읽을 수 없음`);
    }
  }
  return { level: reasons.length === 0 ? 'managed' : 'unmanaged', reasons };
}

export const UNCHECKED: PolicyTrust = {
  level: 'unchecked',
  reasons: ['이 환경에서는 정책 위치 권한을 검사하지 않았습니다'],
};

export const TRUST_TEXT: Record<TrustLevel, string> = {
  managed: '관리형 (관리자만 바꿀 수 있음)',
  unmanaged: '비관리형 - 사용자가 정책을 바꿀 수 있어 보안 보장 없음',
  unchecked: '권한 검사 안 함',
};
