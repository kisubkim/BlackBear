# 정책 배포 가이드: 처음부터 순서대로

관리자 정책을 만들어 서명하고, 정책 서버에 올려 회사 PC가 받아 가게 하는 전체 과정입니다. 처음 한 번 하는 일(1~3장, 6장)과 정책을 바꿀 때마다 하는 일(8장)을 나눠 적었습니다.

정책 항목의 뜻은 [관리자 매뉴얼](ADMIN_GUIDE.md), 서버를 띄우는 방법은 [운영 서버 가이드](SERVER_OPERATIONS.md), 자동 업데이트와 텔레메트리는 [텔레메트리·업데이트 설정 가이드](TELEMETRY_AND_UPDATES.md), 회사 스킬(정책 원본 옆 `skills` 폴더 → `skills.zip`)은 [스킬 설정 가이드](SKILLS.md)에 있습니다.

---

## 0. 한눈에 보기

```text
 관리 PC (개인 키가 있는 곳)               정책 서버 (https)                    회사 PC
 ┌──────────────────────────┐             ┌─────────────────────────┐         ┌──────────────────────────┐
 │ policy.json (원본)        │ prepare-    │ policy/policy.json       │ 시작할 때 │ C:\ProgramData\Blackbear │
 │ keys\corp-2026.private.pem├─policy────▶│ policy/policy-signing.json├────────▶│   policy.json            │
 │ keys\policy-signing.json  │ (+publish)  │                         │ 받아 감  │   policy-signing.json    │
 └──────────────────────────┘             └─────────────────────────┘         └──────────────────────────┘
```

- **정책은 서명해서만 내보냅니다.** PC는 `policy-signing.json`의 공개 키로 서명을 확인하고, 맞지 않거나 만료되었거나 버전이 낮으면 거부합니다(기본 거부).
- **개인 키는 관리 PC에만** 둡니다. 서버와 PC에는 공개 키만 갑니다.
- 처음 한 번은 PC에 정책 파일 두 개를 넣어야 합니다(6장). 그 뒤로는 정책 서버에 올리기만 하면 PC가 받아 갑니다.

| 처음 한 번                                | 정책을 바꿀 때마다                     |
| ----------------------------------------- | -------------------------------------- |
| 1. 관리 PC 준비                           | 8-1. `policy.json` 고치기              |
| 2. 정책 원본 쓰기                         | 8-2. `prepare-policy -Publish` 한 번   |
| 3. 서명 키 만들기                         | 8-3. 한 PC에서 `blackbear policy pull` |
| 4~5. 배포 정책 만들기, 정책 서버에 올리기 |                                        |
| 6. PC에 처음 넣기, 7. 확인                |                                        |

---

## 1. 관리 PC 준비

관리 PC는 정책을 쓰고 서명하는 PC입니다. 정책 서버와 같은 PC여도 되지만, 개인 키를 지키려면 따로 두는 편이 좋습니다.

1. **흑곰 설치**: 정책 검사·서명에 흑곰을 씁니다(MSI 또는 zip).
2. **운영 서버 키트**: 릴리스의 `Blackbear-<버전>-server-kit.zip`을 풉니다(예: `C:\BlackbearAdmin\kit`). Linux는 `.tar.gz`.
3. **정책 서버 주소 적기**: `kit\windows\settings.ps1`의 `$BB_PUBLIC_URL`을 운영 서버 주소로 고칩니다(예: `https://files.corp.local/blackbear`). 정책 주소는 자동으로 `<BB_PUBLIC_URL>/policy/policy.json`이 됩니다.

폴더는 이렇게 두는 것을 권합니다.

```text
C:\BlackbearAdmin\
  kit\                 운영 서버 키트
  policy.json          정책 원본 (서명 전, 사람이 고치는 파일)
  keys\                서명 키 (3장) - 이 폴더는 관리자만 읽게 하고 백업
    corp-2026.private.pem
    policy-signing.json
  deploy\              배포할 파일 (4장에서 자동으로 만들어짐)
    policy.json          서명된 정책
    policy-signing.json  공개 키 + 정책 서버 주소
```

---

## 2. 정책 원본 쓰기

`examples` 폴더(흑곰 설치 폴더 안)의 예시 중 하나를 `C:\BlackbearAdmin\policy.json`으로 복사해 고칩니다.

| 예시                                     | 언제                                                |
| ---------------------------------------- | --------------------------------------------------- |
| `admin-policy.example.json`              | 처음 시작할 때(일반 개발자, 권장)                   |
| `admin-policy.auto-bounded.example.json` | 묻지 않고 계속 진행하되 경계(격리·허용 목록) 안에서 |
| `admin-policy.allow-all.example.json`    | 모든 기능 허용(시험용, 보안상 가장 위험)            |

꼭 고칠 곳은 LLM 서버 주소(`network.model`)와 쓸 모델(`modelProfiles`)입니다. 항목의 뜻은 [관리자 매뉴얼 2장](ADMIN_GUIDE.md#2-정책-항목-전체)에 있습니다.

**기본 LLM 서버도 정책에 넣으세요**(`defaults.provider`, [ADR 0027](ADR/0027-admin-defaults.md)). 사용자 설정에 서버가 없거나 정책이 허용하지 않는 주소이면, 흑곰은 이 서버로 시작합니다. 주소는 `network.model` 허용 목록 안에 있어야 합니다. 목록 밖이면 `policy check`의 참고 항목으로 나오고, 그 기본 서버는 쓰지 않습니다.

```json
"defaults": {
  "provider": { "server": "vllm", "baseUrl": "http://10.0.0.5:8000/v1", "model": "Qwen/Qwen2.5-Coder-32B-Instruct" }
}
```

**사용자 기본 설정(선택)**: 정책 원본 옆에 `config.json`(예: `examples/config.company-default.example.json`)을 두면, 정책과 함께 **평문으로** 배포됩니다. 흑곰을 처음 실행하는 사용자에게 자기 설정 파일이 없으면, 이 파일을 복사해 시작합니다. 0.9.2까지의 zip 설치가 만들어 둔 예시 설정(`10.0.0.5` 서버)이 있으면, 0.9.3부터는 시작할 때 이 파일과 합칩니다. 이전 파일은 `config.json.example-backup`으로 남습니다([ADR 0031](ADR/0031-installer-example-config.md)). 사용자 설정은 정책을 좁히기만 하므로 서명하지 않습니다. 서버 주소는 이 파일보다 정책의 `defaults.provider`에 두는 것이 좋습니다. 그래야 나중에 정책만 바꿔 서버를 옮길 수 있습니다.

```bat
blackbear config check C:\BlackbearAdmin\config.json
```

검사합니다. 모드별로 무엇이 자동·승인·금지인지 표로 나옵니다.

```bat
blackbear policy check C:\BlackbearAdmin\policy.json
```

---

## 3. 서명 키 만들기 (처음 한 번)

```bat
blackbear policy keygen C:\BlackbearAdmin\keys corp-2026
```

- `corp-2026`은 키 ID입니다(영문·숫자·`.` `_` `-`). 연도를 넣어 두면 나중에 키를 바꿀 때 구분하기 쉽습니다.
- `corp-2026.private.pem`(**개인 키, 비밀**)과 `policy-signing.json`(공개 키)이 생깁니다. 이미 있는 파일은 덮어쓰지 않습니다.
- 개인 키는 **관리 PC 밖으로 보내지 말고**, 안전한 곳(암호화된 저장소 등)에 **백업**하세요. 잃어버리면 새 키를 만들어 모든 PC에 새 공개 키를 다시 배포해야 합니다(10장). 유출되면 누구나 유효한 정책을 만들 수 있습니다.
- 0.8.5 이하에서는 키 폴더를 미리 만들어 두어야 합니다(없으면 `BB_INTERNAL` 오류).

---

> **웹으로 하기**: 운영 콘솔([운영 서버 가이드 6.4](SERVER_OPERATIONS.md#64-운영-콘솔-웹-화면))의 관리 화면에서 2장(정책 쓰기·검사)과 4~5장(버전·서명·게시)을 양식으로 할 수 있습니다. 서명은 브라우저 안에서 개인 키 파일로 하고, 키는 서버로 가지 않습니다. 아래는 명령으로 하는 방법입니다.

## 4. 배포할 정책 만들기 (자동)

정책 원본과 키 폴더만 주면 검사, 버전 정하기, 서명, 공개 키 파일 준비까지 한 번에 합니다.

```bat
cd C:\BlackbearAdmin\kit\windows
prepare-policy.cmd C:\BlackbearAdmin\policy.json C:\BlackbearAdmin\keys
```

```sh
# Linux
./prepare-policy.sh ~/blackbear-admin/policy.json ~/blackbear-admin/keys
```

하는 일:

1. `blackbear policy check`로 정책을 검사합니다. 유효하지 않으면 서명하지 않습니다.
2. **정책 버전을 정합니다**: 이전 배포 폴더, 정책 서버에 올라가 있는 버전, `minPolicyVersion` 중 가장 큰 값 + 1. 같은 버전을 두 번 내보내는 실수가 없어집니다.
3. 키 폴더에서 개인 키가 있는 키를 골라 서명합니다(만료: 기본 180일 뒤).
4. `deploy` 폴더(정책 원본 옆)에 **배포할 파일만** 만듭니다.
   - `policy.json`: 서명된 정책
   - `policy-signing.json`: 공개 키 + 정책 서버 주소(`remote.url`, settings의 `BB_PUBLIC_URL/policy/policy.json`)
   - `policy-signing.json`에는 업데이트 확인 미러(`updates.source`, 기본 `BB_PUBLIC_URL/mirror`)도 들어갑니다. PC는 이 미러에서 정책 키로 서명된 새 버전을 흑곰을 끝낼 때 자동으로 설치합니다(`-Mirror none`이면 넣지 않음, [ADR 0028](ADR/0028-update-notice-default.md)). 따로 만들 키는 없습니다. `-Publish`면 그 서버 미러의 릴리스 목록(`release.json`)도 같은 키로 서명하고, 이후 `make-mirror`가 새 버전을 넣을 때마다 자동으로 다시 서명합니다
   - `release.json`: 미러(정책 서버 옆 `mirror`)의 `latest.txt`·`SHA256SUMS.txt`를 받아 정책 키로 서명한 릴리스 목록. **자동 업데이트에 꼭 필요**하며, `publish-policy`가 미러 폴더에 놓습니다. 미러에 새 버전을 넣으면 다시 실행하세요([텔레메트리·업데이트 가이드 2.1](TELEMETRY_AND_UPDATES.md#21-파일-세-개와-순서-꼭-이-순서로))
   - `config.json`(정책 원본 옆에 있거나 `-Config`로 줬을 때): `blackbear config check`로 검사한 사용자 기본 설정. `-Publish`를 쓰면 정책 서버에도 올라가고, 한 줄 설치가 함께 설치합니다
5. 만든 정책의 서명을 공개 키로 다시 확인합니다.

키 폴더의 파일은 바꾸지 않고, 개인 키는 `deploy`에 복사하지 않습니다. `deploy` 폴더는 그대로 MSI의 `POLICYDIR`로 써도 됩니다.

| 옵션 (Windows / Linux)                        | 뜻                                                                         |
| --------------------------------------------- | -------------------------------------------------------------------------- |
| `-Publish` / `--publish`                      | 이 PC가 정책 서버이면 바로 `<BB_ROOT>\policy`에 올림(5장)                  |
| `-Version 7` / `--version 7`                  | 버전을 직접 정함(이미 있는 버전보다 커야 함)                               |
| `-Days 365` / `--days 365`                    | 만료까지 날짜 수(기본 180)                                                 |
| `-Expires 2027-06-30` / `--expires …`         | 만료일을 직접 정함                                                         |
| `-Kid corp-2026` / `--kid …`                  | 키 폴더에 개인 키가 여러 개일 때 고름                                      |
| `-Out D:\deploy` / `--out …`                  | 배포 폴더 위치                                                             |
| `-Mirror https://…/mirror` / `--mirror …`     | 자동 업데이트 미러(기본: 정책 서버 옆 `mirror`, `none`이면 업데이트 안 함) |
| `-Config D:\config.json` / `--config …`       | 사용자 기본 설정(기본: 정책 원본 옆의 `config.json`)                       |
| `-Url https://…/policy.json` / `--url`        | 정책 서버 주소(기본: settings의 `BB_PUBLIC_URL/policy/policy.json`)        |
| `-RefreshMinutes 30` / `--refresh-minutes 30` | PC가 정책 서버를 확인하는 간격(5~1440분, 기본 60)                          |

---

## 5. 정책 서버에 올리기

정책 서버는 [운영 서버 가이드](SERVER_OPERATIONS.md)대로 미리 띄워 둡니다.

- **관리 PC가 정책 서버이면**: 4장 명령에 `-Publish`(Linux `--publish`)를 붙이면 만들고 바로 올립니다.
- **다른 서버이면**: `deploy` 폴더를 서버로 옮겨 서버에서 올립니다.

  ```bat
  publish-policy.cmd D:\deploy\policy.json D:\deploy\policy-signing.json
  ```

올릴 때 서명·만료·버전을 다시 확인하고(낮은 버전은 거부), 공개 키 파일도 함께 올립니다. 공개 키 파일은 한 줄 설치가 처음 설치하는 PC에 넣을 때 씁니다. 공개 키라 내줘도 안전합니다.

확인:

```bat
check-server.cmd
```

`정책 서버` 항목이 "서명된 정책: 버전 N"으로 통과하고, 미러 항목에 "한 줄 설치가 정책도 설치"가 나오면 됩니다.

---

## 6. PC에 처음 넣기

PC가 정책 서버를 알고 서명을 확인하려면 `policy.json`과 `policy-signing.json`이 PC의 정책 폴더(Windows `C:\ProgramData\Blackbear`, Linux `/etc/blackbear`)에 한 번 들어가야 합니다. 이 폴더는 관리자만 쓸 수 있어야 하므로(관리형) 어느 방법이든 관리자 권한이 필요합니다.

| 방법                          | 명령                                                                                                | 맞는 곳                            |
| ----------------------------- | --------------------------------------------------------------------------------------------------- | ---------------------------------- |
| **A. 사내 미러의 한 줄 설치** | 사용자가 `irm https://files.corp.local/blackbear/mirror/get.ps1 \| iex` → 승인 창에서 "예"          | 사용자가 직접 설치하는 회사        |
| **B. MSI + POLICYDIR**        | `msiexec /i Blackbear-<버전>-x64.msi /qn POLICYDIR=\\fileserver\blackbear\deploy\`                  | 배포 도구(Intune·SCCM)가 있는 회사 |
| C. install-policy             | 관리자 권한으로 `install-policy.cmd policy.json policy-signing.json`(zip 패키지나 MSI 설치 폴더 안) | 몇 대만 손으로                     |
| D. Linux                      | `curl -fsSL https://…/mirror/get.sh \| sh`(sudo 암호) 또는 `sudo ./install-policy.sh …`             | Linux PC                           |

- A는 정책 서버의 두 파일을 받아 설치합니다([운영 서버 가이드 6.3](SERVER_OPERATIONS.md#63-한-줄-설치로-정책까지-설치)). 사용자가 관리자가 아니어서 승인하지 못하면 프로그램만 설치되고, 관리자가 실행할 명령(`$env:BLACKBEAR_POLICY_ONLY='1'; irm …/get.ps1 | iex`)이 화면에 나옵니다.
- B의 `POLICYDIR` 폴더에는 `deploy`의 파일만 두세요. MSI는 그 폴더의 `policy*.json`과 `config*.json`을 모두 복사합니다.
- 어느 방법이든 `config.json`(사용자 기본 설정)이 있으면 함께 들어갑니다. A는 정책 서버에 `config.json`이 있을 때만 받고, C·D는 `policy.json` 옆의 `config.json`을 함께 옮깁니다.
- 이미 정책이 있는 PC에는 다시 넣지 않아도 됩니다. 정책 서버에서 받아 갑니다.

---

## 7. 확인

한 PC에서 일반 사용자로:

```bat
blackbear policy pull
blackbear doctor
```

`doctor`에서 볼 것:

| 항목           | 기대                                                         |
| -------------- | ------------------------------------------------------------ |
| 관리자 정책    | `C:\ProgramData\Blackbear\policy.json` 또는 "정책 서버 사본" |
| 정책 위치 권한 | `[OK] 관리형`                                                |
| 정책 서명      | `서명 확인됨 · 키 corp-2026 · 정책 버전 N · 만료일`          |
| 정책 서버      | 서버 이름 · 60분마다 · 마지막으로 받음                       |

한두 대에서 확인한 뒤 전체로 넓히세요. 정책이 잘못되면 그 PC의 흑곰은 아무것도 하지 못합니다(기본 거부).

---

## 8. 정책을 바꿀 때마다

```bat
notepad C:\BlackbearAdmin\policy.json                     :: 1. 고치기
blackbear policy check C:\BlackbearAdmin\policy.json       ::    (선택) 미리 보기
cd C:\BlackbearAdmin\kit\windows
prepare-policy.cmd C:\BlackbearAdmin\policy.json C:\BlackbearAdmin\keys -Publish   :: 2. 만들고 올리기
```

(정책 서버가 다른 PC이면 `-Publish` 없이 만들고 5장처럼 `deploy`를 옮겨 올립니다.)

3. 한 PC에서 `blackbear policy pull` 후 `blackbear doctor`로 새 버전을 확인합니다.
4. 다른 PC는 흑곰을 시작할 때, 마지막 확인에서 `refreshMinutes`(기본 60분)가 지났으면 받아 갑니다. 흑곰은 시작할 때 정책을 읽으므로 **켜 둔 흑곰은 다시 시작해야** 적용됩니다.

버전은 자동으로 올라가므로 직접 정하지 않아도 됩니다.

### 8.1 흑곰 새 버전을 배포할 때마다 (순서가 중요)

자동 업데이트는 미러의 서명된 릴리스 목록(`release.json`)이 있어야 설치합니다. 이 목록은 미러의 `latest.txt`·`SHA256SUMS.txt`를 보고 정책 개인 키로 만듭니다. 그래서 **미러를 먼저, 목록은 그다음**입니다.

```text
① 서버      make-mirror.cmd <릴리스 파일 폴더>              미러에 새 버전 + latest.txt·SHA256SUMS.txt
② 관리 PC   prepare-policy.cmd <policy.json> <keys 폴더>    미러 주소에서 두 파일을 읽어 release.json 서명(deploy\)
③ 서버      publish-policy.cmd <deploy>\policy.json <deploy>\policy-signing.json
                                                            release.json을 mirror\ 에 놓음
```

- ②의 출력에 "release.json 미러의 버전 x를 서명", ③에 "릴리스 목록도 올렸습니다(버전 x)"가 나오면 끝입니다.
- 순서를 바꾸면(②를 ① 전에 하면) 예전 버전의 목록이 됩니다. 그러면 PC는 새 버전을 알리기만 하고 설치하지 않습니다. ②③을 다시 하면 됩니다.
- 정책을 바꾸지 않았어도 ②③을 합니다. 정책 버전이 하나 올라가는 것은 문제없습니다.
- 서버에 키를 두는 방식과 자세한 내용은 [텔레메트리·업데이트 설정 가이드 2.1](TELEMETRY_AND_UPDATES.md#21-파일-세-개와-순서-꼭-이-순서로)에 있습니다.

---

## 9. 정기적으로 할 일

- **만료 전에 다시 서명**: 서명한 정책은 만료일(기본 180일)이 지나면 거부됩니다. 내용이 같아도 만료 한 달 전쯤 8장의 명령을 다시 실행하세요(버전이 1 올라가고 만료일이 새로 정해짐). 만료 14일 전부터 PC 화면과 `publish-policy`가 경고합니다.
- **서버 인증서 갱신**: https 인증서 만료일도 함께 관리하세요.
- **`check-server`를 정기 실행**: 감시 도구에 연결하면 정책 서버가 멈추거나 정책이 만료되는 것을 미리 압니다.

---

## 10. 키 바꾸기, 키가 유출되었을 때

공개 키 파일은 정책 서버로 자동 갱신하지 않습니다. 같은 경로로 키까지 바꿀 수 있으면 서명이 의미가 없기 때문입니다([관리자 매뉴얼 6.1](ADMIN_GUIDE.md#61-원칙)). 키를 바꿀 때는 PC에 새 공개 키를 관리자 권한으로 다시 넣습니다.

1. 새 키: `blackbear policy keygen C:\BlackbearAdmin\keys-2027 corp-2027`
2. 옮기는 동안 PC가 두 키를 모두 믿게 하려면 새 `policy-signing.json`의 `keys`에 예전 키 항목도 함께 둡니다(유출이 아닐 때만).
3. `prepare-policy.cmd policy.json C:\BlackbearAdmin\keys-2027`로 새 키로 서명한 배포 폴더를 만듭니다.
4. 새 `deploy` 폴더를 6장 B·C(MSI `POLICYDIR`, `install-policy`)로 모든 PC에 넣고, 정책 서버에도 올립니다.
5. 유출이었다면 새 `policy-signing.json`에서 예전 키를 빼고, `minPolicyVersion`을 지금 버전으로 올려 예전 정책이 다시 쓰이지 않게 합니다.

---

## 11. 문제 해결

| 증상                                                      | 원인과 해결                                                                                                                    |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `policy keygen`이 `[BB_INTERNAL] 예기치 않은 오류`        | 0.8.5 이하에서 키 폴더가 없을 때. 폴더를 먼저 만들거나 0.8.6 이상을 쓰세요                                                     |
| `prepare-policy`: "정책이 유효하지 않습니다"              | 나온 항목을 고치고 `blackbear policy check`로 다시 확인                                                                        |
| `prepare-policy`: "정책 서버에 연결하지 못함"             | 정책 서버 버전을 몰라 이전 `deploy` 폴더 기준으로 버전을 정했습니다. 서버의 버전이 더 높으면 `-Version`으로 그보다 크게 주세요 |
| `prepare-policy`: "흑곰(blackbear.mjs)을 찾지 못했습니다" | 관리 PC에 흑곰을 설치하거나, 환경 변수 `BLACKBEAR_MJS`에 `blackbear.mjs` 경로를 주세요                                         |
| `publish-policy`: "지금 올라가 있는 버전보다 낮습니다"    | PC는 낮은 버전을 롤백으로 거부합니다. `prepare-policy`를 다시 실행하면 버전이 자동으로 올라갑니다                              |
| PC `doctor`: "서명 확인 실패", "모르는 키"                | PC의 `policy-signing.json`이 다른 키. 6장 방법으로 이번 `deploy`의 `policy-signing.json`을 다시 넣으세요                       |
| PC `doctor`: "버전이 낮음"                                | 그 PC가 더 높은 버전을 본 적이 있음. 더 높은 버전으로 다시 만들어 올리세요                                                     |
| PC `doctor`: "정책 위치 권한 비관리형"                    | 사용자가 정책 폴더를 쓸 수 있음. `install-policy`나 MSI로 다시 넣으면 권한이 바로잡힙니다                                      |
| PC `doctor`: "정책 서버 받기 실패", 리디렉션              | `remote.url`이 최종 https 주소가 아님(http→https, 끝의 `/`). [운영 서버 가이드 7.2](SERVER_OPERATIONS.md#72-자주-나오는-문제)  |
| PC `doctor`: 인증서 오류                                  | 사내 CA 인증서가 PC의 신뢰 저장소에 있는지(흑곰 0.8.4+는 운영체제 저장소를 믿음)                                               |
| MSI로 넣었는데 정책이 이상함                              | `POLICYDIR`에 다른 `policy*.json`(서명 전 원본 등)이 같이 있었음. `deploy`의 두 파일만 두세요                                  |
| 정책을 올렸는데 PC에 반영되지 않음                        | `refreshMinutes`가 지나지 않았거나 흑곰을 다시 시작하지 않음. `blackbear policy pull` 후 다시 시작                             |
