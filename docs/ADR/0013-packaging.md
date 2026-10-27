# ADR 0013: 패키징·배포 (Phase 8)

- 상태: 채택(Accepted)
- 날짜: 2026-10-27
- 결정자: 권리자(Kisub Kim)
- 관련: [ADR 0012](0012-enterprise-policy.md)(정책 위치 권한), ROADMAP Phase 8, LICENSING_STRATEGY

## 맥락

1차 패키징(2026-10-24)으로 다음은 이미 갖춰져 있었습니다.

- Windows zip과 Linux tar.gz. 두 파일 모두 Node.js 런타임을 포함합니다.
- 관리자 권한 없이 사용자 단위로 설치하는 스크립트
- `bb` 이름 충돌 시 등록하지 않는 동작

Phase 8에서 남은 일은 다음과 같습니다.

- 정책 폴더 권한을 다루는 설치 방법
- 서명된 바이너리
- SBOM과 고지 파일 동봉
- 깨끗한 환경에서 설치 → `doctor` → 대화 → 제거 시나리오
- `bb` 충돌 시 미등록 테스트

## 결정

### 1. 프로그램과 정책을 따로 설치

- **프로그램**: 지금처럼 사용자 단위로 설치합니다. 관리자 권한은 필요 없습니다.
  - Windows: `%LOCALAPPDATA%\Programs\Blackbear` + 사용자 PATH
  - Linux: `~/.local/share/blackbear` + `~/.local/bin`
  - 업데이트는 같은 방식으로 덮어씁니다. Blackbear 폴더나 빈 폴더만 교체합니다.
- **관리자 정책**: 관리자 권한으로 한 번 배포합니다.
  - `install-policy.cmd`(Windows):
    - `%ProgramData%\Blackbear`의 상속 권한을 끊고 Administrators·SYSTEM은 모든 권한, Users는 읽기만 줍니다. 권한은 SID로 지정합니다.
    - 소유자를 Administrators로 바꾸고, 정책과 `policy-signing.json`을 복사합니다.
  - `install-policy.sh`(Linux): `/etc/blackbear`를 root 0755로, 파일을 root 0644로 둡니다.
  - 이 스크립트로 배포한 정책은 ADR 0012 검사에서 "관리형"이 됩니다. 프로그램 설치(사용자)와 정책 배포(관리자·배포 도구)를 나눠 두어, 사용자가 프로그램을 다시 설치해도 정책은 그대로입니다.
- **MSI 같은 설치 프로그램은 만들지 않았습니다.** WiX 같은 추가 도구가 필요하고, 사내 배포 도구(SCCM·Intune 등)는 zip + 스크립트도 배포할 수 있습니다. 필요해지면 같은 스크립트를 감싸면 됩니다.
- `install.ps1 -NoPath`: 사용자 PATH를 바꾸지 않습니다. 관리형 배포와 설치 테스트에 씁니다. 제거 스크립트는 PATH에 Blackbear가 있을 때만 PATH를 고칩니다.

### 2. SBOM·고지·체크섬

- 압축 안에 넣는 것:
  - `sbom.cdx.json`: 운영 의존성의 CycloneDX SBOM
  - `THIRD_PARTY_NOTICES.txt`
  - `node/LICENSE`
  - `docs/USER_GUIDE.md`
- 릴리스에 `SHA256SUMS.txt`(두 압축 파일의 SHA-256)를 함께 올립니다. 내려받은 쪽에서는 `sha256sum -c` / `Get-FileHash`로 확인합니다.

### 3. 코드 서명: 절차만

- 코드 서명 인증서가 없어 이번에는 서명하지 않습니다. 포함된 `node.exe`는 Node.js 프로젝트가 서명한 그대로입니다.
- 서명하지 않은 대상: 스크립트(`*.ps1`)와 번들(`blackbear.mjs`). 사내 인증서가 생기면 `npm run package` 전에 템플릿 스크립트에 `Set-AuthenticodeSignature`를 적용하는 단계를 추가합니다.
- 그때까지 무결성은 체크섬과, 내부 배포 경로(사내 저장소)에 의존합니다.

### 4. Node 단일 실행 파일(SEA): 계속 보류

- Node 24의 SEA는 CommonJS만 받는데, Ink·yoga-layout이 최상위 await을 써서 묶이지 않습니다(1차 때와 같음).

### 5. 설치 시나리오 자동 테스트

- `npm run test:install`(`npm run package` 뒤)로 두 시나리오를 돌립니다.
  - Windows: 임시 프로필과 임시 폴더에서 `install.ps1 -NoPath`
  - Linux: WSL Ubuntu-24.04 또는 Linux에서 임시 HOME
- 확인 순서:
  1. 설치(프로그램, 설정, SBOM, 설명서)
  2. `--version`
  3. `doctor`
  4. 모의 모델 대화
  5. 같은 이름의 `bb`를 PATH 앞에 두고 다시 설치: `bb` 미등록, 안내 문구, 다른 `bb`가 가려지지 않음
  6. 제거: 프로그램과 링크는 지우고, 사용자 데이터는 남기고, 사용자 PATH는 그대로
- Linux에서 root로 돌리면 `install-policy.sh`(root 0644)도 확인합니다.

## 결과

- 개발 PC(Windows 11)와 WSL Ubuntu 24.04에서 두 시나리오가 통과했습니다.
- "깨끗한 VM" 확인은 아직입니다. 개발 PC에는 이미 Node·설정이 있어 깨끗한 환경이 아닙니다. VM(Windows 11, Ubuntu)에서의 확인, 관리자 권한으로 `install-policy.cmd`를 실행해 "관리형"이 나오는지, 코드 서명은 `docs/MANUAL_CHECKS_PENDING.md`에 남깁니다.
- 이것으로 Phase 8의 코드 작업은 끝났습니다. 남은 일은 실제 환경 확인과 인증서가 필요한 서명입니다.
