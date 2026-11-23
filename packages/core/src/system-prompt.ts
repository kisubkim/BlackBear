// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

/**
 * The system prompt (ADR 0030): Blackbear's own, then the company's from the
 * admin policy. Nothing else: the user's own prompt is no longer used. The
 * company part is guidance for the model; what must not happen is enforced by
 * the policy and the sandbox, never by these words.
 */
export function withCompanyPrompt(base: string, company: string | null): string {
  if (!company) return base;
  return [
    base,
    '# 회사 지침',
    '관리자가 정한 이 회사의 지침입니다. 따르되, 위의 Blackbear 규칙과 부딪히면 Blackbear 규칙을 따르세요.',
    company,
  ].join('\n\n');
}
