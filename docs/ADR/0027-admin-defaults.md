# ADR 0027: 정책의 기본 LLM 서버와 사용자 기본 설정 배포

- 상태: 채택 (2026-11-19)
- 관련: ADR 0012(기업 정책), ADR 0014(MSI·한 줄 설치), ADR 0016(정책 서버), ADR 0022(운영 서버 키트)

## 맥락

- LLM 서버 주소(`provider.baseUrl`)는 지금까지 사용자의 `config.json`에만 있었습니다.
  - 주소가 비어 있으면 흑곰이 시작하지 못합니다.
  - 주소가 정책의 허용 목록과 맞지 않아도 시작하지 못합니다.
  - 그래서 정책을 배포한 뒤에도 PC마다 `/server add`나 설정 파일 편집이 필요했습니다.
- 사람의 결정(2026-11-19)
  - 기본 정보는 정책 배포 때 함께 넣습니다.
  - 특히 서버 주소는 정책에 둡니다.
  - `config.json`은 평문으로 배포해도 됩니다.
  - 처음에는 무조건 그 `config.json`으로 시작합니다.

## 결정

1. **정책 `defaults.provider`**
   - 관리자가 기본 LLM 서버를 적습니다: `server`, `baseUrl`, `model`, `toolCalling`, `contextTokens`, `apiKeyEnv`.
   - 정책은 서명되므로, 서버 주소를 중앙에서 바꾸면 정책 서버를 거쳐 PC에 반영됩니다.
   - 이 주소는 `network.model` 허용 목록 안에 있어야 합니다. 밖이면 쓰지 않고 정책 참고(`admin_default_not_allowed`)로 알립니다. 기본 거부를 넓히지 않습니다.
2. **시작할 때 서버 고르기**(`packages/engine/src/runtime.ts`)
   - 사용자 설정에 서버가 없으면 정책의 기본 서버를 씁니다. 사용자가 고른 모델은 그대로 둡니다.
   - 사용자 설정의 서버를 정책이 허용하지 않고 기본 서버가 있으면, 화면 알림과 함께 기본 서버와 그 모델을 씁니다.
   - `--base-url`이나 `--mock`을 명시하면 그대로 둡니다. 허용 여부는 지금처럼 검사합니다.
3. **사용자 기본 설정 `config.json`**(평문, 서명 없음)
   - 정책 폴더(Windows `C:\ProgramData\Blackbear`, Linux `/etc/blackbear`)의 `config.json`이 사용자 기본 설정입니다.
   - 사용자 설정 파일이 없을 때(처음 실행) 사용자 설정 위치로 복사하고, 화면에 알립니다.
     - 이미 있는 사용자 설정은 덮어쓰지 않습니다.
     - 사용자 설정 형식에 맞지 않는 파일은 복사하지 않고 알립니다.
   - 사용자 설정은 정책을 좁히기만 하므로 서명하지 않습니다. 정책 폴더는 관리자만 쓸 수 있습니다.
   - 개발용 정책 경로(`BLACKBEAR_ADMIN_POLICY`)를 쓸 때는 복사하지 않습니다.
4. **배포 경로**
   - `prepare-policy`는 정책 원본 옆의 `config.json`(또는 `-Config`)을 `blackbear config check`로 검사합니다. 그다음 배포 폴더에 넣고, `-Publish`면 정책 서버에도 올립니다.
   - `publish-policy`: 서명된 정책 옆의 `config.json`(또는 `--config`)을 함께 올립니다.
   - 한 줄 설치(`get.ps1`, `get.sh`)는 정책 서버에 `config.json`이 있으면 받아 함께 설치합니다. 없어도 됩니다.
   - `install-policy`(Windows, Linux)는 `policy.json` 옆의 `config.json`(또는 `-Config`, `BLACKBEAR_DEFAULT_CONFIG`)을 정책 폴더에 둡니다.
   - MSI의 `POLICYDIR`는 `config*.json`도 복사합니다.
5. **서버 없이 시작**: 대화형 실행은 서버가 정해지지 않아도 멈추지 않습니다(예: MSI만 설치한 PC).
   - 서버 없음 자리(`NoServerProvider`)로 시작합니다.
   - 첫 화면에 "먼저 /server add 로 OpenAI 호환 서버를 추가" 안내와 정책이 허용한 서버 주소를 보여 줍니다.
   - 질문을 보내면 같은 안내가 오류로 나오고, `/server add`로 서버를 고르면 바뀝니다.
   - `blackbear ask`처럼 비대화형 실행은 지금처럼 오류로 끝납니다.
6. **표시**
   - `blackbear policy show`와 `/config policy`에 "기본 LLM 서버"를 보여 줍니다.
   - `blackbear config check`는 서버가 없는 설정이면 정책의 기본 서버를 말해 줍니다.

## 결과

- 확인
  - 단위 테스트(engine)
    - 기본 서버 사용
    - 허용된 사용자 서버는 유지, 거부된 서버는 대체
    - 허용 목록 밖 기본 서버 무시
    - 첫 실행 복사(이후 덮어쓰지 않음)
    - 잘못된 기본 설정 거부
  - 단위 테스트(서버 키트): `prepare-policy`가 `config.json`을 검사해 배포 폴더와 정책 서버에 넣고, 잘못된 설정이면 서명 전에 멈춤
- 확인하지 못한 것
  - 실제 PC에서 한 줄 설치와 MSI `POLICYDIR`로 `config.json`이 들어가는지(관리자 권한, UAC)
  - 운영 콘솔의 정책 양식에 `defaults.provider` 입력란 추가(다음 단계)
