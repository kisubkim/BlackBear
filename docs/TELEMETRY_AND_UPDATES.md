# 텔레메트리·업데이트 설정 가이드

흑곰의 **사용 현황 수집(텔레메트리)**과 **자동 업데이트**를 켜는 방법을 처음부터 순서대로 정리했습니다. 정책 배포의 기본 순서는 [정책 배포 가이드](POLICY_DEPLOYMENT.md)에 있고, 이 문서는 그 위에 두 기능을 더하는 방법만 다룹니다. 항목의 자세한 뜻은 [관리자 매뉴얼](ADMIN_GUIDE.md) 7장(업데이트)과 8장(감사와 관측)에 있습니다.

예시 파일:

| 파일                                                   | 내용                                                         |
| ------------------------------------------------------ | ------------------------------------------------------------ |
| `examples/admin-policy.telemetry-updates.example.json` | 기본 예시 정책에 `telemetry`(OTLP 수집기)와 `updates`를 더함 |
| `examples/config.telemetry-updates.example.json`       | 사용자 설정: 지표 보내기·새 버전 알림(둘 다 켬, 끄기만 가능) |
| `examples/otel-collector.example.yaml`                 | 수집기(OpenTelemetry Collector) 예시 설정                    |

---

## 1. 한눈에 보기

| 기능          | 기본                                                              | 켜는 곳                                                | 필요한 것                                                |
| ------------- | ----------------------------------------------------------------- | ------------------------------------------------------ | -------------------------------------------------------- |
| 자동 업데이트 | `prepare-policy`로 배포한 PC는 **켜짐**(미러가 있을 때 자동 설치) | `policy-signing.json`의 미러(자동) 또는 정책 `updates` | 서버 키트의 미러, 정책 서명 키(따로 만들 키 없음)        |
| 텔레메트리    | **꺼짐**(아무것도 PC 밖으로 나가지 않음)                          | 정책 `telemetry.otlp`                                  | OpenTelemetry 수집기(OTLP/HTTP), 필요하면 토큰 환경 변수 |

둘 다 **관리자 정책에서만 켭니다**. 사용자 설정(`config.json`)으로는 끌 수만 있습니다(`telemetry.export: false`, `updates.notify: false`).

---

## 2. 자동 업데이트

### 2.1 파일 세 개와 순서 (꼭 이 순서로)

자동 업데이트는 미러 폴더(`<BB_ROOT>\mirror`)의 파일 세 개로 동작합니다. **손으로 만들거나 옮기는 파일은 없습니다.** 명령이 만들어 제자리에 둡니다.

| 파일             | 만드는 명령                                                 | 놓이는 곳           | 내용                                        |
| ---------------- | ----------------------------------------------------------- | ------------------- | ------------------------------------------- |
| `latest.txt`     | 서버의 `make-mirror`                                        | `<BB_ROOT>\mirror\` | 미러의 최신 버전 한 줄(예: `0.9.1`)         |
| `SHA256SUMS.txt` | 서버의 `make-mirror`                                        | `<BB_ROOT>\mirror\` | 미러에 있는 설치 파일들의 체크섬            |
| `release.json`   | 관리 PC의 `prepare-policy` → 서버의 `publish-policy`가 옮김 | `<BB_ROOT>\mirror\` | 위 두 파일을 **정책 개인 키로 서명한 목록** |

- PC는 `release.json`의 서명이 정책 공개 키와 맞을 때만 그 버전을 **자동 설치**합니다.
- `release.json`이 없거나 예전 버전이면, 체크섬으로 찾은 새 버전을 **알리기만** 하고 설치하지 않습니다.
- `release.json`은 `latest.txt`·`SHA256SUMS.txt`를 보고 만드는 파일입니다. 그래서 **미러에 새 버전을 넣은 다음에** 만들어야 합니다. 순서가 바뀌면 예전 버전의 목록이 됩니다.
- 관리 PC의 `prepare-policy`는 두 파일을 **미러 주소(`BB_PUBLIC_URL/mirror`)에서 HTTP로** 읽습니다. 관리 PC에서 그 주소가 브라우저로 열려야 합니다. PC들이 업데이트를 받는 주소와 같은 주소입니다.

#### 순서 A: 개인 키를 관리 PC에만 둘 때 (권장, 정책 배포 가이드의 기본)

새 버전을 배포할 때마다 아래 순서로 합니다.

```text
① 서버      make-mirror.cmd <릴리스 파일 폴더>
              → mirror\ 에 설치 파일, latest.txt, SHA256SUMS.txt (새 버전)
              → "release.json이 없습니다(또는 예전 버전)" 경고가 나오면 정상: 아직 ②③ 전
② 관리 PC   prepare-policy.cmd C:\BlackbearAdmin\policy.json C:\BlackbearAdmin\keys
              → 미러 주소에서 latest.txt·SHA256SUMS.txt를 읽어 서명
              → 배포 폴더(deploy\)에 policy.json, policy-signing.json, release.json
              → "release.json  미러의 버전 0.9.1을 서명한 릴리스 목록" 줄을 확인
③ 서버      배포 폴더를 서버로 옮겨
            publish-policy.cmd <deploy>\policy.json <deploy>\policy-signing.json
              → 정책은 policy\ 에, release.json은 mirror\ 에
              → "릴리스 목록도 올렸습니다(버전 0.9.1, PC가 자동 설치)" 줄을 확인
④ PC        다음 시작 때 확인 → 바로 설치하고 새 버전으로 시작(0.10.2부터)
            바로 보려면: blackbear update check
```

- ②에서 "release.json 없음: 미러의 목록을 받지 못했습니다"가 나오면, 관리 PC에서 미러 주소가 열리는지 확인하세요. ①을 하지 않았어도 이 메시지가 나옵니다.
- ③에서 "미러의 최신은 x입니다"가 나오면 ①과 ② 사이에 미러가 또 바뀐 것입니다. ②③을 다시 합니다.
- 관리 PC가 서버에 접속할 수 없는 망이면, 미러 폴더를 공유 폴더로 열고 ②에 `-MirrorFolder \\서버\공유\mirror`(Linux `--mirror-folder`)를 붙입니다. 그 폴더의 두 파일을 읽어 `release.json`을 그 자리에 바로 서명하므로, ③에서 따로 옮기지 않아도 됩니다.

#### 순서 B: 서버에 개인 키를 둘 때 (한 번 설정하면 이후 자동)

1. 처음 한 번: 서버에서 `prepare-policy.cmd … -Publish`를 실행합니다.
   - 정책을 올리고, 그 서버 미러의 `release.json`을 서명합니다.
   - 어떤 키로 서명했는지를 서버 키트 폴더(`state\`)에 기록합니다.
2. 그 뒤로는 새 버전마다 `make-mirror`만 실행합니다. 버전을 넣을 때마다 `release.json`을 같은 키로 **자동으로 다시 서명**합니다. 출력에 "release.json을 서명했습니다"가 나옵니다.

개인 키가 서버에 있으면, 서버를 장악한 사람이 정책과 업데이트를 모두 서명할 수 있습니다. 서버 관리가 엄격할 때만 이 방식을 쓰세요.

#### 처음 켤 때 (한 번만)

- PC에 **새 `policy-signing.json`**이 들어가야 업데이트가 켜집니다. 이 파일에는 미러 주소(`updates.source`)가 들어 있습니다.
- 새로 설치하는 PC는 한 줄 설치, MSI `POLICYDIR`, `install-policy`가 넣어 줍니다.
- **이미 정책이 있는 PC는 다시 설치**해야 합니다(한 줄 설치를 `BLACKBEAR_POLICY_ONLY=1`로). 정책 서버에서 받는 것은 `policy.json`뿐이라 `policy pull`로는 바뀌지 않습니다.
- 사용자 설치(한 줄 설치, MSI 두 번 눌러 설치, zip)는 **흑곰을 시작할 때** 확인해, 새 버전이 있으면 화면이 뜨기 전에 설치하고 새 버전으로 다시 시작합니다(0.10.2부터, [ADR 0039](ADR/0039-update-at-start.md)). 쓰는 중에 새 버전이 나오면 입력창 위에 "새 버전 x.y.z 준비됨 · 다시 시작하면 적용"이 보이고, 끝낼 때 설치합니다.
- MSI 설치는 스스로 설치하지 않고 "새 버전 x.y.z 있음"만 보여 줍니다. 새 MSI를 배포 도구로 내보내세요.

끄려면 `prepare-policy … -Mirror none`으로 미러를 넣지 않거나, 정책에 `"updates": { "mode": "off" }`를 적습니다.

### 2.2 정책에 직접 적기 (미러가 다른 서버에 있을 때, 버전 고정)

```json
"updates": {
  "mode": "auto",
  "source": "https://files.corp.local/blackbear/mirror",
  "keys": [{ "kid": "corp-2026", "publicKey": "<keys\\policy-signing.json의 publicKey>" }],
  "checkIntervalHours": 1,
  "version": "0.8.11"
}
```

| 항목                 | 뜻                                                                                                   |
| -------------------- | ---------------------------------------------------------------------------------------------------- |
| `mode`               | `auto`(시작할 때·끝낼 때 설치, 서명 필요) · `notify`(알리기만, 체크섬만 봄) · `off`                  |
| `source`             | 미러 폴더 주소. 이 주소 밖으로는 접속하지 않고 리디렉션도 따르지 않음                                |
| `keys`               | 릴리스 목록 서명 공개 키. **정책 서명 키를 그대로 쓰면 됩니다**(`keys\policy-signing.json`의 `keys`) |
| `version`            | 이 버전까지만 설치(시험이 끝난 버전만 퍼뜨릴 때). 빼면 미러의 최신 버전                              |
| `checkIntervalHours` | 확인 간격(1~168시간)                                                                                 |

미러가 서버 키트 밖에 있으면, 새 버전을 넣을 때마다 관리 PC에서 릴리스 목록을 서명해 함께 올립니다.

```bat
blackbear release sign <미러 폴더> C:\BlackbearAdmin\keys\corp-2026.private.pem corp-2026 2027-06-30
```

### 2.3 확인

| 어디서 | 무엇을                                                                                 |
| ------ | -------------------------------------------------------------------------------------- |
| PC     | `blackbear doctor`, `/status`의 "업데이트" 줄(모드·마지막 확인·새 버전)                |
| PC     | `blackbear update check`(지금 확인만), `blackbear update`(지금 받아 설치, 사용자 설치) |
| 정책   | `blackbear policy check policy.json`의 `[업데이트]`                                    |
| 미러   | `check-server`로 미러 파일·체크섬과 `release.json`이 있는지 확인                       |

**먼저 PC에서 `blackbear doctor`를 보세요.** 업데이트 관련 줄이 셋 나옵니다.

| 줄            | 보는 것                                                                                           |
| ------------- | ------------------------------------------------------------------------------------------------- |
| 업데이트 설정 | 모드(자동 설치/알림만), 미러 주소, 서명 키, 확인 간격. 꺼져 있으면 **왜 꺼졌는지**와 할 일이 나옴 |
| 설치 방식     | 사용자 설치(zip·한 줄 설치)만 스스로 설치. **MSI는 알리기만** 하고 설치하지 않음                  |
| 업데이트      | 지금 미러에 물어본 결과: 최신 / 새 버전 있음 / 확인 실패와 이유(예: `release.json: HTTP 404`)     |

`policy pull`은 `policy.json`만 받습니다. 미러 주소가 든 `policy-signing.json`은 바뀌지 않으므로, 업데이트가 꺼져 있다고 나오면 정책을 다시 설치하세요. 흑곰 안에서는 `/status`의 "업데이트" 줄에 마지막 확인과 마지막 실패 이유가 나옵니다.

| 증상                              | 원인과 조치                                                                                                                                                                                                                                            |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 새 버전을 넣었는데 PC가 모름      | 확인 간격(기본 1시간)이 아직 안 지남 → `blackbear update check`로 바로 확인. `release.json`이 예전 버전 → [2.1](#21-파일-세-개와-순서-꼭-이-순서로)의 ②③(관리 PC `prepare-policy` → 서버 `publish-policy`), 서버에 키가 있으면 `make-mirror` 다시 실행 |
| "업데이트: 꺼짐"                  | PC의 `policy-signing.json`에 미러가 없음 → 새 파일을 다시 설치. 또는 정책에 `mode: off`                                                                                                                                                                |
| 자동 설치가 안 되고 "있음"만 보임 | 미러에 `release.json`이 없거나 예전 버전([2.1](#21-파일-세-개와-순서-꼭-이-순서로) ②③), MSI 설치, 또는 정책이 `notify`. MSI는 배포 도구로 교체                                                                                                         |
| `release.json` 서명 오류          | 다른 키로 서명했거나 만료 → [2.1](#21-파일-세-개와-순서-꼭-이-순서로) ②③ 다시                                                                                                                                                                          |

---

## 3. 텔레메트리 (OpenTelemetry)

### 3.1 무엇이 나가나

흑곰은 허용 목록에 있는 값만 보냅니다. **질문, 코드, 파일 내용, 도구 결과는 보내지 않습니다**([ADR 0011](ADR/0011-observability.md)).

| 종류       | 이름                                                                    | 내용                                                    |
| ---------- | ----------------------------------------------------------------------- | ------------------------------------------------------- |
| 추적       | `bb.turn`, `bb.tool`                                                    | 요청 한 번과 도구 호출: 걸린 시간, 상태, 도구·모델 이름 |
| 지표       | `bb.turns`, `bb.turn.duration`, `bb.tool.duration`                      | 요청 수, 요청·도구 시간                                 |
| 지표       | `bb.llm.duration`, `bb.llm.ttft`, `bb.llm.tokens`, `bb.llm.output_rate` | LLM 응답 시간, 첫 글자까지 시간, 토큰 수, 속도          |
| 지표       | `bb.policy.denials`                                                     | 정책이 막은 횟수                                        |
| 로그(선택) | `blackbear.audit`                                                       | `auditLogs: true`일 때 감사 기록 사본(해시·개수·이름만) |

모든 데이터의 `service.name`은 `blackbear`입니다.

### 3.2 수집기 띄우기

**가장 쉬운 방법: 운영 콘솔로 받기**([ADR 0036](ADR/0036-console-otlp.md)). 운영 서버 키트의 콘솔(`start-console`)이 OTLP를 받아 관리 화면 "사용 현황"에 모읍니다. 정책 `endpoint`에 콘솔 주소(예: `https://files.corp.local:8090`)를 넣으면 끝입니다. 토큰·보관 기간은 [운영 서버 가이드 6.4](SERVER_OPERATIONS.md#64-운영-콘솔-웹-화면)에 있습니다.

사내 관측 시스템(Prometheus, Grafana 등)으로 보내려면 OpenTelemetry Collector(OTLP/HTTP 수신)를 사내에 하나 둡니다. 흑곰은 `<endpoint>/v1/traces`, `/v1/metrics`, `/v1/logs`로 JSON을 보냅니다.

```bash
# 예: Docker로 띄우기 (설정은 examples/otel-collector.example.yaml)
docker run -d --name otelcol -p 4318:4318 \
  -v /etc/otelcol/config.yaml:/etc/otelcol-contrib/config.yaml \
  -v /var/lib/otelcol:/var/lib/otelcol \
  otel/opentelemetry-collector-contrib:latest
```

- 예시 설정은 받은 것을 파일(`/var/lib/otelcol/blackbear.jsonl`)로 남깁니다. 운영에서는 내보낼 곳을 사내 관측 시스템(Prometheus, Grafana Tempo·Loki, Elastic 등)으로 바꾸세요.
- 사내망 밖으로 나가지 않게 사내 서버에 두세요. 정책의 `network.model.deny`에 있는 호스트로는 보내지 않습니다.
- `network.model.requireTls: true`인 정책이면 수집기 주소도 `https://`여야 합니다.

### 3.3 정책에 켜기

```json
"telemetry": {
  "otlp": {
    "endpoint": "https://otel.corp.local:4318",
    "headersEnv": { "Authorization": "BLACKBEAR_OTEL_TOKEN" },
    "timeoutMs": 5000,
    "intervalMs": 60000,
    "auditLogs": true
  }
}
```

| 항목         | 기본  | 뜻                                                                                                             |
| ------------ | ----- | -------------------------------------------------------------------------------------------------------------- |
| `endpoint`   | 없음  | 수집기 주소(경로 없이). 없으면 아무것도 보내지 않음                                                            |
| `headersEnv` | `{}`  | 요청 헤더를 **PC의 환경 변수에서** 읽음. 예: `BLACKBEAR_OTEL_TOKEN`에 `Bearer <토큰>`. 토큰은 정책에 넣지 않음 |
| `timeoutMs`  | 5000  | 한 번 보낼 때 기다리는 시간(500~30000)                                                                         |
| `intervalMs` | 60000 | 모아서 보내는 간격(5000~3600000)                                                                               |
| `auditLogs`  | false | 감사 기록 사본도 보냄. PC의 감사 체인을 지워도 밖에 사본이 남음(권장)                                          |

토큰이 필요하면 PC마다 환경 변수를 넣습니다(예: 그룹 정책이나 배포 도구로 `BLACKBEAR_OTEL_TOKEN`). 값이 비어 있으면 헤더 없이 보냅니다.

그다음 [정책 배포 가이드](POLICY_DEPLOYMENT.md) 순서대로 서명해 올리면(`prepare-policy … -Publish`) PC가 다음 시작 때 받아 갑니다.

### 3.4 확인

- `blackbear policy check policy.json`의 `[로그·텔레메트리]`에 수집기 주소와 간격이 나옵니다.
- PC에서 `blackbear doctor`의 "텔레메트리"·"수집기 인증" 줄과 `/status`의 "텔레메트리" 줄을 보고, 대화 몇 번 뒤 수집기 파일(또는 `docker logs otelcol`)에 `blackbear` 데이터가 들어오는지 봅니다.
- 사용자가 끄려면 사용자 설정 `"telemetry": { "export": false }`. 관리자가 켜지 않았으면 이 값과 상관없이 보내지 않습니다.

### 3.5 집계 보기

흑곰은 **보내기만** 합니다. 모으고 보여 주는 것은 받는 쪽이 합니다. 운영 콘솔로 받으면 관리 화면 "사용 현황"에서 요청 수·오류, 토큰, 요청 시간, 모델별·도구별(실패·정책 거부), 흑곰 버전을 날짜별로 바로 봅니다. 아래는 따로 둔 수집기의 경우입니다. 흑곰은 1분(`intervalMs`)마다 그동안 쌓인 지표를 한 번에 보냅니다. 대화가 없던 동안에는 보낼 것이 없습니다.

| 단계                 | 방법                                                                                                                                                  |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. 들어오는지만 확인 | 예시 수집기면 `docker logs otelcol`에 받을 때마다 개수가 찍힘(debug). 파일은 `/var/lib/otelcol/blackbear.jsonl`(한 줄에 한 번 받은 내용)              |
| 2. 숫자 직접 보기    | `grep -o '"name":"bb\.[a-z_.]*"' /var/lib/otelcol/blackbear.jsonl \| sort \| uniq -c`로 어떤 지표가 몇 번 왔는지, `jq`로 `bb.llm.tokens`의 값 합계 등 |
| 3. 대시보드          | 수집기의 내보낼 곳을 Prometheus(지표)·Tempo나 Jaeger(추적)로 바꾸고 Grafana에서 봄. 예: 하루 요청 수 `sum(increase(bb_turns_total[1d]))`              |

자주 보는 지표:

| 알고 싶은 것        | 지표                                          |
| ------------------- | --------------------------------------------- |
| 사용량(요청 수)     | `bb.turns` (모델·상태별)                      |
| LLM 토큰            | `bb.llm.tokens` (`bb.token.type`: 입력·출력)  |
| LLM 응답 속도       | `bb.llm.ttft`(첫 글자까지), `bb.llm.duration` |
| 자주 쓰는 도구·실패 | `bb.tool.duration`의 도구 이름·상태별 개수    |
| 정책이 막은 횟수    | `bb.policy.denials`                           |

Prometheus 이름은 내보내기 설정에 따라 점이 밑줄로 바뀌고, 카운터에는 `_total`이 붙습니다.

---

## 4. 사용자 설정 예시

`examples/config.telemetry-updates.example.json`:

```json
{
  "telemetry": { "export": true },
  "updates": { "notify": true },
  "logging": { "level": "info" }
}
```

- 둘 다 기본값이 `true`라 보통은 적을 필요가 없습니다. **끄기만** 할 수 있고, 관리자가 켜지 않은 기능을 켜지는 못합니다.
- 회사 기본 설정으로 배포하려면 정책 옆에 `config.json`으로 두세요([ADR 0027](ADR/0027-admin-defaults.md)).
