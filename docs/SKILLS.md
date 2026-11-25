# 스킬 설정 가이드

**스킬**은 작업 하나의 방법(지시문과 참고 파일)을 폴더로 묶은 것입니다. 흑곰은 평소에 스킬의 이름과 설명만 알고 있다가, 요청이 설명에 맞으면 그때 지시문을 읽고 따릅니다. 회사의 리뷰 기준, 커밋 형식, 배포 순서처럼 **가끔만 필요한 지시**를 넣는 곳입니다. 늘 필요한 지시는 프로젝트의 `BLACKBEAR.md`에 둡니다.

설계는 [ADR 0029](ADR/0029-skills.md)에 있습니다.

| 예시                                        | 내용                                           |
| ------------------------------------------- | ---------------------------------------------- |
| `examples/skills/commit-message/`           | 커밋 메시지 형식(참고 파일 `examples.md` 포함) |
| `examples/skills/code-review/`              | 코드 리뷰 기준과 결과 형식                     |
| `examples/admin-policy.skills.example.json` | 회사·내·프로젝트 스킬을 모두 켠 정책           |
| `examples/config.skills.example.json`       | 사용자 설정: 스킬 하나 빼기                    |

---

## 1. 스킬 만들기

```text
<스킬 폴더>/
  code-review/
    SKILL.md          ← 꼭 있어야 함
    checklist.md      ← 필요하면(예시, 체크리스트, 스크립트)
```

`SKILL.md`:

```markdown
---
name: code-review
description: 코드 리뷰를 요청받으면(변경 검토, "리뷰해 줘") 회사 기준으로 문제를 찾아 정리합니다
---

# 코드 리뷰

(순서, 볼 것, 결과 형식. 다른 파일은 "checklist.md를 보라"처럼 이름으로 가리킵니다)
```

- `name`: 영문 소문자·숫자·`-`, 64자까지. **폴더 이름과 같게** 씁니다.
- `description`: 모델은 **이 설명만 보고** 스킬을 고릅니다. "무엇을 하는지"보다 "언제 쓰는지"가 드러나게 씁니다.
- 파일 하나는 64KB까지, 회사 스킬 전체는 10MB·파일 500개까지입니다.
- 스킬 안의 스크립트는 **저절로 실행되지 않습니다**. 흑곰이 `run_command`로 실행할 때 지금의 격리와 승인을 거칩니다.
- 다른 CLI의 SKILL.md 스킬 폴더도 형식이 같아 그대로 쓸 수 있습니다.

---

## 2. 어디에 두나

| 출처         | 위치                                                | 기본     | 바꾸는 사람            |
| ------------ | --------------------------------------------------- | -------- | ---------------------- |
| **회사**     | 정책 폴더의 `skills.zip`(배포용) 또는 `skills` 폴더 | 켜짐     | 관리자                 |
| **내 스킬**  | `~/.blackbear/skills/<이름>/SKILL.md`               | 켜짐     | 사용자                 |
| **프로젝트** | 저장소의 `.blackbear/skills/<이름>/SKILL.md`        | **꺼짐** | 저장소에 커밋하는 사람 |

- 이름이 같으면 회사 → 내 → 프로젝트 순서로 앞의 것을 씁니다.
- 프로젝트 스킬은 저장소에 딸려 오는 남의 글이라 모델에게 엉뚱한 지시를 심는 통로가 될 수 있습니다. 그래서 관리자가 켜야만 읽습니다.
- 자료 조사 모드에서는 프로젝트 스킬을 보여 주지 않습니다(작업 폴더 내용이므로).

---

## 3. 관리자: 정책

```json
"skills": { "sources": ["admin", "user"] }
```

| 값                             | 뜻                                             |
| ------------------------------ | ---------------------------------------------- |
| `["admin", "user"]`(기본)      | 회사 스킬과 내 스킬                            |
| `["admin", "user", "project"]` | 저장소의 스킬까지(신뢰하는 저장소만 쓰는 회사) |
| `["admin"]`                    | 회사 스킬만                                    |
| `[]`                           | 스킬을 쓰지 않음                               |

- 스킬이 있으면 모델용 도구 `use_skill`이 저절로 따라옵니다. `tools.allowed`에 적지 않습니다.
- 사용자 설정은 이 범위를 **좁히기만** 합니다(`skills.sources`, `skills.disabled`).
- `blackbear policy check`의 "스킬" 줄, 흑곰의 `/status`에서 확인합니다.

---

## 4. 관리자: 회사 스킬 배포

회사 스킬은 **`skills.zip` 파일 하나**로 배포합니다. config.json과 같은 길로 PC에 들어갑니다.

### 4.1 정책과 함께 (prepare-policy)

정책 원본 옆에 `skills` 폴더를 둡니다. 다른 곳이면 `-Skills <폴더>`로 지정합니다.

```text
C:\BlackbearAdmin\
  policy.json
  config.json        (선택)
  skills\
    code-review\SKILL.md
    commit-message\SKILL.md, examples.md
```

```bat
prepare-policy.cmd C:\BlackbearAdmin\policy.json C:\BlackbearAdmin\keys -Publish
```

- 스킬마다 `SKILL.md`를 검사하고(이름·설명·폴더 이름 일치, 크기), 배포 폴더에 `skills.zip`을 만듭니다. 잘못된 스킬이 있으면 서명하기 전에 멈춥니다.
- `-Publish`면 정책 서버에도 `skills.zip`이 올라갑니다.

### 4.2 운영 콘솔에서

관리자 화면의 **회사 스킬** 탭에서 이름·설명·지시문을 쓰고 **저장해서 정책 서버에 올리기**를 누릅니다. 정책 서버의 `skills.zip`이 바로 바뀝니다. 활동 기록에 누가 어떤 스킬을 올리고 지웠는지 남습니다. 공개 화면에는 배포 중인 스킬 목록이 보입니다.

![운영 콘솔 회사 스킬 탭](images/console/admin-skills.png)

콘솔에서는 `SKILL.md`만 고칩니다. 예시나 스크립트 같은 다른 파일이 있는 스킬은 4.1처럼 폴더로 올리세요(콘솔에서 고치면 다른 파일은 그대로 남습니다).

### 4.3 PC에 넣기

| 방법             | 하는 일                                                        |
| ---------------- | -------------------------------------------------------------- |
| 한 줄 설치       | 정책 서버에 `skills.zip`이 있으면 받아서 정책 폴더에 함께 설치 |
| `install-policy` | `policy.json` 옆의 `skills.zip`을 정책 폴더에 함께 둠          |
| MSI `POLICYDIR`  | 그 폴더의 `skills*.zip`을 함께 복사                            |

흑곰은 정책 폴더의 `skills.zip`을 사용자 캐시(`~/.blackbear/cache/company-skills`)에 풀어 회사 스킬로 읽습니다. zip이 바뀌면 다시 풉니다. 폴더 밖을 가리키는 경로, 큰 파일, 지원하지 않는 압축이 있으면 그 zip은 통째로 쓰지 않습니다.

### 4.4 이미 설치된 PC: 자동으로 바뀜 (0.10.1부터, [ADR 0038](ADR/0038-skills-sync.md))

PC를 다시 설치하지 않아도 회사 스킬이 바뀝니다.

1. 관리자가 정책을 서명할 때(`prepare-policy`, 운영 콘솔의 "서명하고 올리기") 정책 서버의 `skills.zip` 해시가 정책(`skills.zipSha256`)에 자동으로 들어갑니다.
2. PC의 흑곰은 정책 서버에서 새 정책을 받고(1시간마다), 정책의 해시가 PC에 있는 `skills.zip`과 다르면 정책 서버(`policy.json`과 같은 폴더)에서 `skills.zip`을 받습니다.
3. 받은 파일의 해시가 서명된 정책의 값과 같을 때만 씁니다. 사용자 캐시(`~/.blackbear/cache/skills.zip`)에 두므로 관리자 권한이 필요 없습니다.
4. 받지 못하면(서버 문제 등) 정책 폴더의 것을 계속 씁니다.

**운영 콘솔에서 스킬을 고친 뒤에는 정책을 한 번 다시 서명해 올려야** PC가 받아 갑니다(서명된 정책이 그 스킬 묶음을 보증해야 하므로). 회사 스킬 탭에 이 안내가 나오고, 아직 반영되지 않았으면 경고가 보입니다.

---

## 5. 사용자: 쓰는 법

```text
/skill                          쓸 수 있는 스킬 목록
/skill code-review 지금 변경 리뷰해 줘
```

- 따로 고르지 않아도 설명에 맞는 요청이면 흑곰이 `use_skill`로 읽습니다(도구 줄에 `use_skill 이름`).
- 스킬 하나를 끄려면 사용자 설정 `"skills": { "disabled": ["이름"] }`, 모두 끄려면 `"skills": { "sources": [] }`.

### 5.1 주소에서 스킬 받기 (0.10.1부터)

팀이 공유하는 스킬을 http·https 주소에서 받아 **내 스킬 폴더**(`~/.blackbear/skills`)에 넣습니다.

```text
/skill add https://files.corp.local/skills/review/SKILL.md      받을 스킬을 보여 줌(아직 안 넣음)
/skill add https://files.corp.local/skills/review/SKILL.md yes  넣기
/skill add https://files.corp.local/skills/team-skills.zip      여러 스킬 묶음(zip)
/skill update [이름]           받았던 주소에서 다시 받기(바뀐 것만)
/skill remove <이름>           내 스킬 폴더에서 지우기
/skill sources                 주소에서 받은 스킬과 그 주소
```

터미널에서는 `blackbear skill add <주소> [-y]`, `blackbear skill update [이름]`, `blackbear skill remove <이름>`, `blackbear skill sources`입니다.

- 받는 것: `SKILL.md` 하나, 또는 스킬 폴더들을 묶은 zip(운영 콘솔·`prepare-policy`가 만드는 `skills.zip`과 같은 형식, 맨 위에 `SKILL.md`가 있는 zip은 스킬 하나).
- **스킬은 모델이 따르는 지시문입니다.** 넣기 전에 이름·설명을 보여 주니 믿을 수 있는 곳의 것만 넣으세요.
- 직접 만든 스킬이나 다른 주소에서 받은 같은 이름의 스킬은 덮어쓰지 않습니다.
- 자동으로 다시 받지는 않습니다. 바뀐 것은 `/skill update`로 받습니다.
- 회사 정책이 개인 스킬(`skills.sources`의 `user`)을 허용해야 하고, `network.model.requireTls`면 https만, 정책이 막은 호스트에서는 받지 않습니다. 리다이렉트는 따르지 않습니다.

### 5.2 개인 모드에서

개인 모드([ADR 0033](ADR/0033-personal-mode.md))에는 회사가 없으므로 회사 스킬도 없습니다. 내 스킬 폴더(`~/.blackbear/skills`)의 스킬만 씁니다. 직접 만들거나 5.1처럼 주소에서 받으며, 고친 것은 바로 적용됩니다(흑곰이 요청마다 다시 읽음).

---

## 6. 문제 해결

| 증상                                | 원인과 조치                                                                                                   |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `/skill`에 스킬이 없음              | 폴더 위치·`SKILL.md` 이름 확인, 앞부분 `---` 사이에 `name`·`description`이 있는지. 정책 `skills.sources` 확인 |
| 프로젝트 스킬이 안 보임             | 기본으로 꺼져 있음. 관리자 정책에 `"project"`                                                                 |
| 회사 스킬이 안 바뀜                 | PC의 정책 폴더에 새 `skills.zip`이 들어가야 함(4.3)                                                           |
| 모델이 스킬을 안 씀                 | 설명을 "언제 쓰는지"가 드러나게 고치거나, `/skill <이름> <요청>`으로 직접 고르기                              |
| prepare-policy가 "review: …"로 멈춤 | 그 스킬의 `SKILL.md` 앞부분이나 폴더 이름이 맞지 않음                                                         |
