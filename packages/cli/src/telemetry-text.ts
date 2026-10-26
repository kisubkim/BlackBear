// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import type { EffectivePolicy } from '@blackbear/policy';
import type { TelemetrySummary } from '@blackbear/telemetry';

function seconds(ms: number | null): string {
  return ms === null ? '-' : `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)}초`;
}

/** This session's numbers for /status (ADR 0011). */
export function performanceText(s: TelemetrySummary): string {
  if (s.turns === 0) return '아직 끝난 턴이 없습니다';
  const lines = [
    `턴 ${s.turns}회 · 평균 ${seconds(s.turnAvgMs)} · 첫 토큰까지 평균 ${seconds(s.ttftAvgMs)}`,
    `생성 ${s.outputRateAvg === null ? '-' : `${s.outputRateAvg.toFixed(1)}토큰/초`} · 토큰 입력 ${s.promptTokens.toLocaleString()} / 출력 ${s.completionTokens.toLocaleString()}`,
  ];
  if (s.toolCalls > 0 || s.denials > 0) {
    lines.push(
      `도구 ${s.toolCalls}회 · 평균 ${seconds(s.toolAvgMs)}${s.denials > 0 ? ` · 거부 ${s.denials}회` : ''}`,
    );
  }
  return lines.join('\n');
}

/** Where traces and metrics go (ADR 0011). */
export function telemetryText(policy: EffectivePolicy): string {
  const otlp = policy.telemetry.otlp;
  return otlp
    ? `OTLP 수집기로 보냄: ${otlp.endpoint} (${Math.round(otlp.intervalMs / 1000)}초마다, 이름·수·시간만)`
    : '보내지 않음 (관리자 정책에 telemetry.otlp 없음 또는 사용자 설정으로 끔)';
}
