# ADR 0041: VS Code 확장에 흑곰 CLI를 넣고 처음 열 때 설치

- 상태: 채택
- 날짜: 2026-11-28
- 관련: [ADR 0018](0018-vscode-extension.md) VS Code 확장, [ADR 0032](0032-one-install-location.md) 설치 위치, [ADR 0040](0040-app-list.md) 앱 목록

## 배경

- 확장은 PC에 설치된 흑곰을 `serve --stdio`로 띄워 씁니다. 그래서 흑곰 CLI를 먼저, 같은 버전으로 설치해야 했고, 설치 직후에는 열려 있던 VS Code가 새 PATH를 몰라 흑곰을 찾지 못했습니다.
- 사람의 결정: VS Code 확장을 설치할 때 흑곰 본체도 같이 설치되게. 방식은 "확장 안에 설치 파일을 넣고 처음 열 때 CLI를 설치"(설치는 하나, 터미널과 같이 씀).
- VS Code는 확장을 설치하는 순간 확장의 코드를 실행하지 않습니다. 그래서 설치는 확장을 처음 열 때 합니다.
- 흑곰은 Node 22.13 이상이 필요하고, VS Code 1.90의 Node는 20입니다. VS Code의 Node로 본체를 돌릴 수 없어 Node 런타임째 넣어야 합니다.

## 결정

- 플랫폼별 VSIX를 만듭니다: `Blackbear-vscode-<버전>-win32-x64.vsix`, `-linux-x64.vsix`(`TargetPlatform`). 각각 같은 릴리스의 zip·tar.gz를 그대로 담고(`extension/core/`), `core.json`에 버전, 플랫폼, 파일 이름, sha256을 둡니다. CLI 없는 VSIX는 압축 파일이 없을 때(개발)만 만듭니다.
- 확장은 시작할 때 CLI를 찾고(PATH, 그다음 사용자 설치 폴더), 버전을 `--version`으로 읽어 정합니다(`setup.ts` `planCore`).
  - 없음 → 설치할지 묻고(모달), 승인하면 사용자 설치 폴더에 설치합니다.
  - 확장보다 낮은 zip 설치 → 업데이트할지 묻습니다. 거절하면 그 버전에서는 다시 묻지 않습니다.
  - MSI(`installed-by-msi.txt`), 그 밖의 설치(Program Files 등), `blackbear.path` → 바꾸지 않고 안내만 합니다.
  - 같거나 새 버전 → 그대로 씁니다.
  - 명령 "흑곰: 흑곰 CLI 설치/업데이트"는 거절한 뒤에도 다시 묻습니다.
- 설치는 VSIX의 `install-core.ps1`/`install-core.sh`가 압축을 임시 폴더에 풀고 그 안의 `install.ps1`/`install.sh`를 실행합니다. 결과는 zip 설치와 같습니다(사용자 PATH, 앱 목록, 자동 업데이트). 설치 전에 sha256을 확인하고, Windows에서 흑곰이 그 폴더에서 실행 중이면 아무것도 바꾸지 않고 끝냅니다(코드 3, "흑곰 창을 닫고 다시").
- 설치 직후 그 VS Code 창의 새 터미널에서도 `blackbear`가 되도록 PATH를 앞에 붙입니다(`environmentVariableCollection`, 창이 닫히면 사라짐).
- VS Code는 다른 플랫폼의 VSIX도 설치하므로, `core.json`의 플랫폼이 다르면 설치하지 않고 맞는 파일을 안내합니다.
- 빌드 순서가 `package.mjs` → `vsix.mjs` → `msi.mjs`로 바뀝니다. `vsix.mjs`가 자기 파일들을 `SHA256SUMS.txt`에 더합니다.

## 결과

- 사용자는 VS Code 확장 하나만 설치하면 됩니다. 터미널과 VS Code가 같은 흑곰과 설정을 씁니다.
- VSIX가 커집니다(Windows 약 39MB, Linux 약 49MB). 공개 Marketplace에는 올리지 않으므로 크기 제한 문제는 없습니다.
- 확인: 확장 단위 테스트(계획·문구·찾기), 설치 테스트(`install-vsix.mjs`: 실제 VSIX를 풀어 설치, 실행 중이면 거부), 임시 프로필의 VS Code가 플랫폼 VSIX를 설치함. 실제 VS Code에서 묻기 → 설치 → 대화는 수동 점검 항목입니다.
