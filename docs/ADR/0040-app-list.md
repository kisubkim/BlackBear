# ADR 0040: 어떤 설치든 Windows 앱 목록에 등록

- 상태: 채택
- 날짜: 2026-11-28

## 배경

- zip 방식 설치(`install.cmd`, MSI가 없는 미러에서 한 줄 설치)는 Windows 앱 목록에 나오지 않았습니다. 사용자는 지우는 방법을 찾을 수 없었습니다(집 PC에서 발견).
- MSI(사용자 단위, PC 전체)는 Windows Installer가 앱 목록에 등록합니다(`ARPSYSTEMCOMPONENT` 없음).

## 결정

- zip 설치의 `install.ps1`은 사용자 단위로 앱 목록에 등록합니다: `HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\Blackbear`. 관리자 권한이 필요 없고, Windows 10·11의 "설정 → 앱"과 제어판 "프로그램 및 기능"이 모두 이 위치를 읽습니다.
  - 값: 이름, 버전, 게시자, 설치 위치, 크기, 아이콘, `UninstallString`·`QuietUninstallString` = 설치 폴더의 `uninstall.cmd`, `NoModify`·`NoRepair`.
- `uninstall.ps1`은 이 폴더를 가리키는 항목(`DisplayName` = Blackbear, `InstallLocation` = 설치 폴더)을 지웁니다. 흑곰 창이 열려 있으면 반쯤 지우지 않고 닫으라고 알립니다.
- 자동 업데이트(`APPLY_PS1`)는 이 폴더의 기존 항목 이름으로 다시 써서 버전을 갱신하고, 항목이 없던 설치에는 만들지 않습니다(`-NoAppEntry`). 그래서 0.10.2 이하 zip 설치는 0.10.3을 직접 설치해야 목록에 생깁니다.
- `get.ps1`이 zip 설치를 MSI로 바꿀 때 zip 항목을 지웁니다(MSI가 자기 항목을 만듦).
- 설치 테스트는 실제 사용자의 항목을 건드리지 않도록 `-AppKeyName Blackbear-test-<임의>`(설치·제거 확인) 또는 `-NoAppEntry`(`BLACKBEAR_NO_APP_ENTRY=1`)를 씁니다.

## 결과

- 어떤 방법으로 설치했든 "설정 → 앱 → 설치된 앱 → Blackbear → 제거"로 지웁니다.
- 사용자 데이터(`~/.blackbear`)와 회사 정책 폴더는 제거해도 남습니다(기존과 같음).
- 실제 사용자 계정의 앱 목록 표시(Windows 10·11 화면)는 수동 점검 항목입니다.
