# ADR 0004: Git 조회 도구를 자식 프로세스 없이 구현

- 상태: 채택(Accepted)
- 날짜: 2026-10-24
- 결정자: 권리자(Kisub Kim) - 세 가지 선택지 중 "순수 JS 라이브러리" 선택

## 맥락

ROADMAP Phase 3에는 Git 조회 도구(status, diff, log)가 있고, AGENTS.md §5는 "셸·명령 실행 도구는 Phase 5 조건(L2 어댑터 + 승인) 충족 전에는 추가하지 않는다"고 정합니다.

`git` 실행 파일을 고정 인자로만 실행해도 **저장소 설정이 명령을 실행시킬 수 있습니다.** 읽기 명령에서도 다음 경로가 있습니다.

- `core.fsmonitor`: `git status`/`diff`가 설정된 명령을 실행
- `filter.<이름>.clean`/`process` + `.gitattributes`: 변경 파일 비교 중 실행
- `diff.<이름>.textconv`/`command`: diff 출력 시 실행
- `log.showSignature` + `gpg.program`: 로그 출력 시 실행

옵션(`-c core.fsmonitor=false`, `--no-ext-diff`, `--no-textconv` 등)으로 대부분 끌 수 있지만, 필터 이름처럼 임의 이름의 설정까지 빠짐없이 막았다고 보장하기 어렵고, git 버전에 따라 새 경로가 생길 수 있습니다. 또한 자식 프로세스는 Blackbear의 앱 수준 네트워크 검사를 받지 않습니다(SECURITY_ARCHITECTURE §3.3).

## 검토한 선택지

| 선택지                   | 장점                                                          | 단점                                                                       |
| ------------------------ | ------------------------------------------------------------- | -------------------------------------------------------------------------- |
| 순수 JS 라이브러리(채택) | 프로세스 실행 없음, 설정 기반 명령 실행 경로 없음, git 불필요 | 의존성 추가, 큰 저장소에서 느릴 수 있음, worktree·submodule 등 일부 미지원 |
| git 실행 + 보안 옵션     | 빠르고 결과가 git과 동일                                      | AGENTS.md 예외 필요, 설정 기반 실행 경로를 모두 막았다는 보장이 어려움     |
| Phase 5 이후로 미룸      | 위험 없음                                                     | Phase 3의 Git 조회 기능 없음                                               |

## 결정

- `isomorphic-git`(MIT)으로 `.git`을 직접 읽고, diff 텍스트는 `diff`(jsdiff, BSD-3-Clause)로 만듭니다.
- 저장소 탐색은 직접 구현합니다. `isomorphic-git`의 `findRoot`는 Windows 경로에서 프로세스의 현재 디렉터리를 검사하는 결함이 있어(테스트로 발견) 쓰지 않습니다.
- 네트워크 기능(clone, fetch, push)은 호출하지 않습니다. HTTP 클라이언트 모듈(`isomorphic-git/http/*`)도 가져오지 않습니다.
- 작업 트리의 심볼릭 링크는 git과 같이 링크 대상 경로(문자열)로 다루며, 링크가 가리키는 파일 내용을 읽지 않습니다.
- 민감 파일 목록은 Git 도구에도 적용됩니다. status 목록과 diff에서 제외하고 개수만 알립니다.

## 결과

- 회귀 테스트(`packages/tools/test/git-tools.test.ts`)는 fsmonitor·filter·textconv·diff command·gpg 설정을 넣은 저장소에서 status/diff/log를 실행한 뒤 표식 파일이 생기지 않았음을 확인합니다. 나중에 git 실행 방식으로 바꾸면 이 테스트가 실패해야 합니다.
- 제한: `.git` 파일 형태(linked worktree, submodule)는 오류로 알립니다. 새로 추가된(추적 안 되는) 파일은 diff에 포함하지 않습니다(git diff와 같음). 이름 변경 감지는 없습니다.
- 의존성: `isomorphic-git` 직접 의존 1개와 하위 의존성(pako 등)이 추가되었습니다. 라이선스는 [LICENSING_STRATEGY](../LICENSING_STRATEGY.md) §4.1에 기록합니다.
