// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { TRUST_TEXT } from '@blackbear/policy';
import type { AdminPolicyLoad } from '@blackbear/policy';

/** Days a signed policy has left before it expires; warned below this. */
export const EXPIRY_WARN_DAYS = 14;

/** Who may change the admin policy (ADR 0012). */
export function trustText(admin: AdminPolicyLoad): string {
  if (!admin.trust) return '정책 파일 없음';
  const reasons = admin.trust.reasons.slice(0, 3);
  return [TRUST_TEXT[admin.trust.level], ...reasons.map((r) => `- ${r}`)].join('\n');
}

/** Whether the policy is signed, and until when (ADR 0012). */
export function signatureText(
  admin: AdminPolicyLoad,
  now = new Date(),
): { text: string; warn: boolean } {
  const signed = admin.source.signed;
  if (!signed) return { text: '서명 없음 (policy-signing.json 없음)', warn: false };
  const days = Math.floor((Date.parse(signed.expiresAt) - now.getTime()) / 86_400_000);
  return {
    text: `서명 확인됨${signed.origin === 'remote' ? ' · 정책 서버 사본' : ''} · 키 ${signed.kid} · 정책 버전 ${signed.policyVersion} · ${signed.expiresAt.slice(0, 10)} 만료(${days}일 남음)`,
    warn: days < EXPIRY_WARN_DAYS,
  };
}
