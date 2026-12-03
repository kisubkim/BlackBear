# ADR 0014: MSI 설치 프로그램과 한 줄 설치

- 상태: 채택(Accepted)
- 날짜: 2026-10-27
- 결정자: 권리자(Kisub Kim)
- 관련: [ADR 0013](0013-packaging.md), [ADR 0012](0012-enterprise-policy.md)

## 맥락

사람의 요청은 두 가지였습니다.

- MSI 설치 프로그램을 만든다.
- Claude처럼 한 줄로 설치할 수 있게 준비한다. 저장소는 나중에 공개한다.

기업 배포 도구(SCCM, Intune, 그룹 정책)는 MSI를 표준으로 받습니다. 한 줄 설치는 개인 PC나 회사 밖에서 쓰기 편합니다.

## 결정

### 1. MSI: WiX 5.0.2, 사용자 정의 동작 없음

- **도구**: WiX Toolset **5.0.2**를 저장소의 dotnet 도구 목록(`dotnet-tools.json`)에 고정합니다.
  - WiX 6 이상은 공식 바이너리에 "Open Source Maintenance Fee" 계약이 붙습니다. 수익을 내는 사용자는 월 사용료를 내야 합니다.
  - 5.0.2는 MS-RL 라이선스만 적용되어 이 조건이 없습니다.
- **사용자 정의 동작(custom action) 없음**: MSI에는 흑곰 파일과 Windows Installer 표준 테이블만 들어갑니다(`CustomAction`·`Binary` 테이블 없음). 예외: 0.9.4부터 예전 PC 전체 설치를 지우는 동작 하나가 Windows PowerShell을 실행합니다([ADR 0032](0032-one-install-location.md)). `Binary` 테이블은 여전히 없습니다.
  - 그래서 WiX 바이너리를 우리 MSI로 배포하지 않으므로, MS-RL의 상호주의 조건이 MSI에 걸리지 않습니다.
- **PC 전체 설치**(관리자 권한, `msiexec /i ... /qn`):
  - 프로그램은 `C:\Program Files\Blackbear`에 설치하고, 시스템 PATH **맨 끝**에 추가합니다(Environment 테이블).
  - `bb`는 `...\Blackbear\bb\bb.cmd`에 두고, 역시 PATH 맨 끝에 추가합니다.
  - 사용자 정의 동작 없이는 "다른 bb가 있는지" 검사할 수 없습니다. 대신 맨 끝에 붙여 **다른 `bb`가 있으면 그것이 계속 우선**하게 했습니다. 기존 명령을 가리지 않는다는 원칙은 지켜집니다.
  - `BB=0`이면 `bb`를 넣지 않습니다.
- **정책 폴더**: `C:\ProgramData\Blackbear`를 `MsiLockPermissionsEx`(SDDL)로 만듭니다.
  - 권한: 소유자 Administrators, 상속 끊음, Administrators·SYSTEM 모든 권한, Users 읽기·실행. ADR 0012의 "관리형" 조건과 같습니다.
  - `POLICYDIR=<폴더>`를 주면 그 폴더의 `policy*.json`을 복사합니다(MoveFile 테이블).
  - 폴더와 정책은 제거해도 남깁니다(Permanent). 프로그램을 다시 깔아도 정책이 사라지지 않게 하기 위해서입니다.
- **업그레이드**: 고정 UpgradeCode와 MajorUpgrade를 씁니다. 새 버전을 설치하면 이전 버전을 자동으로 교체합니다.
- **빌드**: `npm run package:msi`는 `npm run package`가 만든 `dist/release/msi-stage`로 `dotnet tool run wix build`를 실행합니다. 결과 MSI의 체크섬은 `SHA256SUMS.txt`에 더합니다.
- **사용자 설치(zip)는 그대로 둡니다.** 관리자 권한이 없는 경우를 위해서입니다.

### 2. 한 줄 설치: `install/get.ps1`, `install/get.sh`

- 사용법:
  - Windows: `irm https://raw.githubusercontent.com/kisubkim/BlackBear/main/install/get.ps1 | iex`
  - Linux: `curl -fsSL .../install/get.sh | sh`
- 동작 순서:
  1. 최신 버전을 찾습니다. GitHub API의 releases 목록을 씁니다. 사전 릴리스도 포함하려고 `/releases/latest`가 아닌 목록을 봅니다.
  2. 압축 파일과 `SHA256SUMS.txt`를 내려받습니다.
  3. 체크섬을 비교합니다. **맞지 않으면 설치하지 않습니다.**
  4. 압축 안의 사용자 단위 설치 스크립트를 실행합니다.
- **내부 미러**: `BLACKBEAR_DOWNLOAD_BASE`로 내부 웹 폴더를 지정합니다. 그 폴더에는 파일, `SHA256SUMS.txt`, `latest.txt`를 둡니다. 저장소가 비공개인 동안과 폐쇄망에서는 이 방식을 씁니다.
  - 2026-10-31 보완: `npm run mirror -- <주소> [폴더]`가 미러 폴더를 만들고, 설치 스크립트의 `$mirror`/`MIRROR` 줄에 주소를 넣습니다. 그래서 사용자는 환경 변수 없이 `irm <주소>/get.ps1 | iex` 한 줄로 설치합니다(환경 변수가 있으면 그쪽이 우선). 주소는 http(s)만, 따옴표·`$`·공백 등은 거부. 예전 버전 파일과 체크섬은 유지. `npm run test:install`이 로컬 HTTP 미러로 Windows 한 줄 설치를 실제로 시험합니다.
- 그 밖의 설정: `BLACKBEAR_VERSION`(버전 고정), `BLACKBEAR_INSTALL_DIR`, `BLACKBEAR_NO_PATH=1`.
- **한계**:
  - 체크섬과 압축 파일을 같은 곳에서 받으므로, 배포 서버 자체가 바뀌면 막지 못합니다. 이것은 코드 서명(ADR 0013 §3)과 HTTPS 미러로 보완합니다.
  - `irm | iex`는 받은 스크립트를 바로 실행하므로, 조직 안에서는 미러 주소를 내부 HTTPS로 두세요.

## 결과

- 확인한 것:
  - MSI를 만들고 테이블을 확인했습니다. Environment 2개, MsiLockPermissionsEx(SDDL), MoveFile이 있고, CustomAction·Binary는 없습니다.
  - 관리자 설치(`msiexec /a`)로 파일 배치를 확인했고, 풀린 `blackbear.cmd --version`이 실행됐습니다.
  - 한 줄 설치를 로컬 미러로 확인했습니다. Windows `irm | iex`, WSL `curl | sh` 모두 설치되었고, 체크섬을 바꾸면 설치를 거부했습니다.
- 확인하지 않은 것:
  - **관리자 권한이 필요한 실제 MSI 설치·제거**. `tools/build/test/install-msi.ps1`을 관리자 PowerShell에서 실행하면 확인됩니다(설치, 시스템 PATH, 정책 복사·관리형, bb, 제거 후 정책 유지).
  - GitHub에서 바로 받는 한 줄 설치. 저장소가 공개된 뒤 확인합니다.
