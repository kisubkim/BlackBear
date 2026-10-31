# ADR 0012: 기업 정책 - 정책 위치 권한, 서명된 정책, 감사 로그 체인 (Phase 7)

- 상태: 채택(Accepted)
- 날짜: 2026-10-27
- 결정자: 권리자(Kisub Kim)
- 관련: [ADR 0002](0002-security-policy.md), [ADR 0011](0011-observability.md), SECURITY_ARCHITECTURE §3.4

## 맥락

지금까지는 시스템 경로에 정책 파일만 있으면 관리자 정책으로 믿었습니다. 하지만 Windows의 `%ProgramData%`는 기본 권한상 일반 사용자도 하위 폴더와 파일을 만들 수 있습니다. 그래서 사용자가 정책을 넓혀 쓸 수 있습니다. 감사 로그도 로컬 파일이라 사용자가 고치거나 지울 수 있습니다.

Phase 7의 완료 기준은 두 가지입니다.

- 서명이 맞지 않거나, 만료되었거나, 롤백된 정책이면 기본 거부하는지 테스트한다.
- 쓸 수 있는 정책 위치를 감지하는지 테스트한다.

## 결정

### 1. 정책 위치 권한 검사 (관리형·비관리형)

- **Windows**: 정책 파일과 그 폴더의 소유자, 허용 규칙(ACE)을 SID로 읽습니다.
  - 읽는 방법은 PowerShell `Get-Acl`입니다. 이름은 언어마다 달라 SID를 씁니다.
  - 관리형 조건: 소유자와, 쓰기 권리를 가진 허용 규칙이 모두 SYSTEM·Administrators·TrustedInstaller여야 합니다.
  - 쓰기 권리: 데이터 쓰기·덧붙이기, 속성 쓰기, 삭제, 권한 변경, 소유자 변경, GENERIC_WRITE·ALL. 폴더는 하위 항목 삭제도 포함합니다.
  - 거부 규칙과 하위 항목에만 적용되는 규칙(InheritOnly)은 판정에서 뺍니다.
  - 검사에 약 0.4초가 걸리며, 정책 파일이 있을 때만 합니다.
- **Linux·macOS**: 파일과 폴더가 root 소유이고, 그룹·다른 사용자가 쓸 수 없어야(`mode & 022 = 0`) 관리형입니다.
- **개발용 `BLACKBEAR_ADMIN_POLICY`**: 권한과 관계없이 항상 비관리형입니다.
- **비관리형일 때**: 정책은 그대로 적용합니다. 정책을 막아 버리면 아무것도 쓸 수 없기 때문입니다. 대신 다음 네 곳에 "보안 보장 없음"을 알립니다.
  - `doctor`(경고)
  - `/status`
  - `policy show`
  - TUI 시작 알림
  - 감사 로그에는 `policy.unmanaged`를 남깁니다.

### 2. 서명된 정책 (Ed25519, JWS)

- **형식**: EdDSA(Ed25519) JWS의 flattened JSON 형식입니다.
  - 모양: `{protected, payload, signature}`
  - payload에 넣는 것: `{policyVersion, issuedAt, expiresAt, policy}`
- **공개 키 고정**: 정책과 같은 폴더의 `policy-signing.json`(`keys[{kid, publicKey}]`, `minPolicyVersion`)에 둡니다. 설치 프로그램이 정책과 같은 권한으로 둡니다. 키를 정책 안이나 서버에서 가져오지는 않습니다.
- **이 파일이 있으면 서명된 정책만 받습니다.** 다음 경우는 모두 정책을 **무효(기본 거부)**로 처리합니다.
  - 서명 불일치(`bad_signature`)
  - 모르는 키(`unknown_key`)
  - 만료(`expired`)
  - 발급 시각이 미래인 경우(`not_yet_valid`, 시계 차이 5분 허용)
  - 버전이 낮은 경우(`rollback`)
  - 서명 없는 파일(`malformed`)
- 반대로 서명된 파일인데 `policy-signing.json`이 없어도 무효입니다.
- **롤백 방지**: 정책 버전이 다음 둘 중 큰 값보다 낮으면 거부합니다.
  - 관리자가 정한 하한(`minPolicyVersion`)
  - 이 PC에서 본 가장 높은 버전(`~/.blackbear/policy-state.json`, 키별)
  - 로컬 기록은 사용자가 지울 수 있습니다. 그래서 강한 보장은 하한과 만료 기간이 맡습니다.
- **관리자 도구**:
  - `blackbear policy keygen <폴더> [키 ID]`: 개인 키 PEM과 `policy-signing.json`을 만듭니다. 이미 있는 파일은 덮어쓰지 않습니다.
  - `blackbear policy sign <정책> <개인키> <키 ID> <버전> <만료일>`: 유효한 정책만 서명합니다. 공개 키 파일이 있으면 그 키로 다시 확인합니다.
- **감사**: `policy.signed`(키, 버전), `policy.signature_invalid`(사유).
- 표시: `doctor`, `policy show`, `/status`에 서명 상태와 남은 기간을 보여 줍니다. 14일 미만이면 경고합니다.
- 서명은 node:crypto로 합니다. 추가 의존성은 없습니다.

### 3. 감사 로그 해시 체인과 수집기 전송

- **체인**: 감사 레코드(`category: security`)에 `prev`(앞 감사 레코드의 해시)와 `hash`를 붙입니다. `hash`는 `hash`를 뺀 레코드 JSON의 SHA-256입니다.
  - 다음 실행은 로그 폴더의 마지막 해시에서 이어 씁니다.
  - 진단 레코드는 체인에 넣지 않습니다.
- **검사**: `blackbear audit verify`(이상이 있으면 종료 코드 1)와 `doctor`가 다음 두 가지를 찾습니다.
  - 바뀐 기록: 해시 불일치
  - 빠진 기록: 아무도 쓰지 않은 `prev`
  - 흑곰 여러 개가 동시에 쓰면 체인이 갈라질 수 있어 이것은 허용합니다.
  - 첫 기록이 지워진 기록에 이어지면 "보존 기간으로 삭제됨"으로 알리기만 합니다.
- **한계**: 비밀 키가 없어 모든 기록을 다시 계산해 쓰면 막지 못합니다. 맨 앞과 맨 뒤 기록의 삭제도 구분하지 못합니다.
- **수집기 전송**: 관리자 `telemetry.otlp.auditLogs: true`이면 감사 레코드를 OTLP logs(`/v1/logs`)로도 보냅니다.
  - 본문에는 이벤트 이름이 들어갑니다.
  - 속성에는 레코드의 스칼라 데이터(이미 해시·개수·이름뿐), `prev`, `hash`가 들어갑니다.
  - 표식 누출 테스트에 이 경로를 넣었습니다.

### 4. 원격 정책 서버: 인터페이스만

- `RemotePolicySource`(policy 패키지)를 정했습니다. 서버는 같은 서명 파일을 주고, 키는 로컬에 고정된 것만 씁니다. 서버에 연결되지 않으면 만료 전까지 마지막으로 확인한 사본을 쓰고, 그 뒤에는 기본 거부입니다.
- 구현과 호출은 없습니다.
- 2026-10-31: [ADR 0016](0016-remote-policy.md)에서 구현(주소는 `policy-signing.json`의 `remote`, 시작 시 최대 3초, `blackbear policy pull`).

### 5. 미룬 것: MCP 허용 목록

- 흑곰에는 아직 MCP 클라이언트가 없습니다. 집행하지 않는 설정을 스키마에 넣지 않는다는 원칙에 따라, MCP 기능과 함께 추가합니다.

## 결과

- 테스트:
  - `packages/policy/test/signing.test.ts`: 정상 적용. 변조·다른 키·만료·미래 발급·롤백(이전에 본 버전, 관리자 하한)·서명 없는 파일·키 파일 없는 서명 파일은 모두 기본 거부. 개발용 경로는 비관리형. POSIX 쓰기 가능 감지(Linux에서만 실행).
  - `packages/tools/test/policy-acl.test.ts`: 관리자만 쓸 수 있는 ACL은 관리형. 사용자 쓰기·사용자 소유·하위 항목 삭제 권한은 비관리형. 거부·InheritOnly 규칙은 무시.
  - `packages/telemetry/test/audit-chain.test.ts`: 실행·날짜를 넘는 체인, 바뀐·빠진 기록, 갈라진 체인 허용, 보존 삭제 후 시작, OTLP logs 전송.
  - `packages/cli/test/policy-sign.test.ts`: keygen → sign → 적용 → 파일 변조 시 허용 엔드포인트 없음, 무효 정책 서명 거부, `audit verify` 정상·중간 기록 삭제 감지.
  - `packages/core/test/telemetry.test.ts`: 감사 로그 전송까지 포함한 표식 누출 테스트.
- 실제 Windows에서 확인한 것: 사용자 폴더의 개발용 정책은 비관리형, `C:\Windows\win.ini`는 관리형으로 판정.
- 남는 일: 실제 `%ProgramData%\Blackbear` 설치 권한 확인(Phase 8 설치 프로그램), Linux 실제 경로 확인, 실제 수집기로 logs 수신 확인.
