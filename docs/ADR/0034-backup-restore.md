# ADR 0034: 설정·정책 백업과 복원

- 상태: 채택 (2026-11-24)
- 관련: ADR 0016(정책 서버), ADR 0027(기본 설정), ADR 0033(개인 모드)

## 맥락

- 원격으로 정책·설정을 바꾸기 전에, 문제가 생기면 되돌릴 방법이 필요했습니다.
- 사람의 결정(2026-11-24): 사용자 설정과 회사 정책 폴더를 백업하고, 나중에 다시 불러 적용합니다.

## 결정

1. **명령**: `blackbear backup [파일]`, `blackbear backup list`, `blackbear restore <번호|파일>`. TUI는 `/backup [list]`, `/restore <번호|파일>`.
2. **백업 파일**: JSON 파일 하나(`format: "blackbear-backup"`, `version: 1`). 기본 위치는 `~/.blackbear/backups/blackbear-backup-<날짜-시각>.json`이고, 소유자만 읽을 수 있습니다.
   - 사용자 설정: `config.json`(쓰는 위치 그대로), `personal-policy.json`(`.off` 포함), `policy-state.json`, `policy-remote.json`
   - 정책 폴더: `policy.json`, `policy-signing.json`, `config.json`, `skills.zip`(base64), `no-personal-mode`
   - 읽을 수 없는 파일은 빠집니다. API 키 값은 설정에 없으므로(환경 변수 이름만) 백업에도 없습니다.
3. **복원**
   - 먼저 지금 상태를 새 백업으로 남깁니다. 복원도 되돌릴 수 있습니다.
   - 백업에 있는 이름만 정해진 위치에 씁니다. 모르는 이름(경로가 섞인 이름 포함)이 있으면 아무것도 쓰지 않습니다.
   - 사용자 설정과 개인 정책은 흑곰이 받아들이는 형식인지 확인한 뒤에 씁니다.
   - 정책 폴더는 관리자만 쓸 수 있습니다. 쓸 수 있으면 바로 쓰고, 아니면 파일을 `~/.blackbear/backups/restore-<시각>/`에 두고 관리자 명령을 알려 줍니다.
   - 백업에 개인 정책이 없으면 지금의 개인 정책은 `.off`로 비켜 둡니다.
   - 적용은 흑곰을 다시 시작할 때입니다.
4. **기록**: 감사 기록 `backup.created`, `backup.restored`(파일 수만, 내용 없음).

## 결과

- 서명된 회사 정책을 예전 것으로 되돌려도, 흑곰은 본 적 있는 정책 버전보다 낮으면 받아들이지 않습니다(ADR 0012 되돌리기 방지). 그래서 `policy-state.json`도 함께 되돌립니다. 정책 서버가 새 정책을 주면 다음 시작 때 그것이 이깁니다.
- 세션·로그·스킬은 백업하지 않습니다.
