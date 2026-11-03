// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { basename } from 'node:path';
import { verifyAuditChain } from '@blackbear/telemetry';
import { ExitCode } from '../io.js';
import type { Runtime } from '@blackbear/engine';

const PROBLEM_TEXT = {
  edited: '기록이 바뀜(해시 불일치)',
  missing_before: '앞 기록이 빠짐(이전 해시를 가진 기록 없음)',
} as const;

/** `blackbear audit verify`: checks the audit hash chain in the log folder (ADR 0012). */
export function auditVerify(runtime: Runtime, json: boolean): number {
  const report = verifyAuditChain(runtime.logDir);
  if (json) {
    runtime.io.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    const lines = [
      `로그 폴더: ${runtime.logDir}`,
      `파일 ${report.files}개 · 감사 기록 ${report.records}개`,
      ...(report.startsMidChain
        ? ['첫 기록이 지워진 이전 기록에 이어집니다(보존 기간이 지나 삭제된 파일).']
        : []),
      report.breaks.length === 0 ? '체인 이상 없음' : `체인 이상 ${report.breaks.length}건:`,
      ...report.breaks.map((b) => `  ${basename(b.file)}:${b.line} ${PROBLEM_TEXT[b.problem]}`),
      '※ 체인은 중간 기록이 빠지거나 바뀐 것을 찾습니다. 모든 기록을 다시 쓰는 것까지 막지는 못하므로, 관리자가 수집기 전송(telemetry.otlp.auditLogs)을 켜면 밖에 사본이 남습니다.',
      '',
    ];
    runtime.io.stdout.write(lines.join('\n'));
  }
  return report.breaks.length === 0 ? ExitCode.Ok : ExitCode.Failure;
}
