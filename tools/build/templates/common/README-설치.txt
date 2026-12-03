Blackbear {{VERSION}} - 사내 로컬 LLM용 터미널 코딩 에이전트
=========================================================

Node.js 실행 파일(v{{NODE_VERSION}})이 함께 들어 있어 따로 설치할 필요가 없습니다.

1. 설치
   Windows : 압축을 풀고 install.cmd 를 실행 (관리자 권한 필요 없음)
             설치 위치 %LOCALAPPDATA%\Programs\Blackbear, 사용자 PATH에 등록
   Linux   : 압축을 풀고 ./install.sh 실행 (root 필요 없음)
             설치 위치 ~/.local/share/blackbear, ~/.local/bin/blackbear 링크
             glibc 2.28 이상 (Ubuntu 20.04+, RHEL 8+)
   설치하지 않고 바로 쓰려면 압축을 푼 폴더에서 blackbear.cmd(Windows) 또는 ./blackbear(Linux)를 실행합니다.

2. 관리자 정책 (필수)
   정책이 없으면 모든 LLM 서버가 거부됩니다(기본 거부). 받은 policy.json 을 다음 위치에 둡니다.
     Windows : C:\ProgramData\Blackbear\policy.json (관리자 권한 필요)
     Linux   : /etc/blackbear/policy.json (root 필요)
   시험용으로는 시스템 정책이 없을 때만 환경 변수 BLACKBEAR_ADMIN_POLICY=<정책 파일 경로> 를 쓸 수 있습니다.
   예시: examples/admin-policy.example.json

3. 사용자 설정
   설치는 ~/.blackbear/config.json 을 만들지 않습니다. 처음 실행할 때 정책 옆에 회사 기본 설정
   (config.json)이 있으면 그것으로 시작하고, 없으면 대화 화면에서 /server add 로 서버를 등록하라고 안내합니다.
   직접 만들려면 examples/config.example.json(vLLM)을 복사해 provider.baseUrl 과 provider.model 을 고치세요.
   Ollama, llama.cpp 는 examples/config.ollama.example.json, config.llamacpp.example.json 참고.

4. 확인
   blackbear doctor      정책, 설정, 서버 연결 점검
   blackbear             대화 시작 (/help 로 명령 목록)

5. 제거
   Windows : 설정 > 앱 > 설치된 앱 > Blackbear > 제거 (또는 설치 폴더의 uninstall.cmd)
   Linux   : ~/.local/share/blackbear/uninstall.sh
   설정·세션·로그(~/.blackbear)는 지우지 않습니다.

관리자 정책 배포(관리자): Windows는 관리자 권한으로 install-policy.cmd <policy.json> [policy-signing.json],
  Linux는 sudo ./install-policy.sh <policy.json> [policy-signing.json]. 사용자가 바꿀 수 없는 위치에 둡니다.

SBOM: sbom.cdx.json (CycloneDX, 포함된 의존성 목록)

사용 설명서: docs/USER_GUIDE.md (화면 예시는 docs/images, Markdown 미리보기에서 보기 좋음)

라이선스: LICENSE(MIT), 제3자 라이선스: THIRD_PARTY_NOTICES.txt, node/LICENSE
