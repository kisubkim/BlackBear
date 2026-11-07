// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import type { EffectivePolicy } from './policy.js';

export interface PolicyRisk {
  /** Stable identifier for tests and machine output. */
  id: 'auto-unisolated-commands';
  /** One line for screens (Korean UI text). */
  text: string;
}

/**
 * Combinations the policy allows that leave no boundary at all (ADR 0021 §5).
 * They are warnings, not errors: the admin may choose them on purpose.
 *
 * Auto mode with "allow" for commands runs them without a question; with the
 * "none" isolation those commands reach every file and the whole network, so
 * one prompt injection can send the PC's files out.
 */
export function policyRisks(policy: EffectivePolicy): PolicyRisk[] {
  const risks: PolicyRisk[] = [];
  const e = policy.execution;
  const autoModel = Object.values(policy.models.profiles).some(
    (p) => p.maxMode === 'auto' && p.tools.includes('run_command'),
  );
  if (
    e.shell === 'enabled' &&
    e.isolations.includes('none') &&
    policy.modes.includes('auto') &&
    policy.approval.execute === 'allow' &&
    policy.tools.allowed.includes('run_command') &&
    autoModel
  ) {
    risks.push({
      id: 'auto-unisolated-commands',
      text:
        '자동 모드에서 격리 없이(none) 명령을 묻지 않고 실행할 수 있습니다. 명령이 PC의 모든 파일과 네트워크에 닿아, ' +
        '프롬프트 인젝션 하나로 파일이 밖으로 나갈 수 있습니다. 시험 PC가 아니면 isolation에서 none을 빼거나 modes.approval.execute를 ask로 두세요.',
    });
  }
  return risks;
}
