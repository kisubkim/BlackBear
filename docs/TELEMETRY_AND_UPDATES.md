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

### 2.1 가장 쉬운 방법: 서버 키트에 맡기기 (정책 수정 없음)

서버 키트([운영 서버 가이드](SERVER_OPERATIONS.md))로 미러와 정책 서버를 한 서버에서 운영하면 정책에 아무것도 적지 않아도 됩니다([ADR 0028](ADR/0028-update-notice-default.md)).

1. **미러에 새 버전을 넣습니다.**
   ```bat
   make-mirror.cmd                    :: Linux: ./make-mirror.sh
   ```
2. **정책을 만들어 올립니다**(처음 한 번, 이후에는 정책을 바꿀 때만).
   ```bat
   prepare-policy.cmd C:\BlackbearAdmin\policy.json C:\BlackbearAdmin\keys -Publish
   ```
   - 배포 `policy-signing.json`에 미러 주소(`updates.source`, 기본 `BB_PUBLIC_URL/mirror`)가 들어갑니다.
   - 같은 정책 키로 미러의 릴리스 목록(`release.json`)을 서명합니다.
   - 서명한 키 폴더의 위치를 서버 키트 폴더(`state/`)에 기록합니다. 이후 `make-mirror`가 버전을 넣을 때마다 **자동으로 다시 서명**합니다.
3. **PC에 새 `policy-signing.json`을 한 번 넣습니다.** 한 줄 설치, MSI `POLICYDIR`, `install-policy` 중 하나를 씁니다. 이미 정책이 있는 PC는 다시 넣어야 켜집니다. 공개 키 파일은 정책 서버에서 받지 않기 때문입니다.
4. 그 뒤로는 PC가 시작할 때(24시간마다) 미러를 확인합니다.
   - 사용자 단위 설치(zip, 한 줄 설치): 흑곰을 끝낼 때 설치합니다. 입력창 위에 "새 버전 x.y.z 준비됨 · 다시 시작하면 적용"이 보입니다.
   - MSI 설치: 설치하지 않고 "새 버전 x.y.z 있음"만 보입니다. 새 MSI를 배포 도구로 내보내세요.

끄려면 `prepare-policy … -Mirror none`으로 미러를 넣지 않거나, 정책에 `"updates": { "mode": "off" }`를 적습니다.

### 2.2 정책에 직접 적기 (미러가 다른 서버에 있을 때, 버전 고정)

```json
"updates": {
  "mode": "auto",
  "source": "https://files.corp.local/blackbear/mirror",
  "keys": [{ "kid": "corp-2026", "publicKey": "<keys\\policy-signing.json의 publicKey>" }],
  "checkIntervalHours": 24,
  "version": "0.8.11"
}
```

| 항목                 | 뜻                                                                                                   |
| -------------------- | ---------------------------------------------------------------------------------------------------- |
| `mode`               | `auto`(끝낼 때 설치, 서명 필요) · `notify`(알리기만, 체크섬만 봄) · `off`                            |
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

| 증상                              | 원인과 조치                                                                                                                  |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| 새 버전을 넣었는데 PC가 모름      | 확인 간격(24시간)이 아직 안 지남 → `blackbear update check`. `release.json`이 예전 버전 → `make-mirror` 다시 실행(자동 서명) |
| "업데이트: 꺼짐"                  | PC의 `policy-signing.json`에 미러가 없음 → 새 파일을 다시 설치. 또는 정책에 `mode: off`                                      |
| 자동 설치가 안 되고 "있음"만 보임 | MSI 설치이거나 정책이 `notify`. MSI는 배포 도구로 교체                                                                       |
| `release.json` 서명 오류          | 다른 키로 서명했거나 만료 → `prepare-policy -Publish` 다시 실행                                                              |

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

OpenTelemetry Collector(OTLP/HTTP 수신)를 사내에 하나 둡니다. 흑곰은 `<endpoint>/v1/traces`, `/v1/metrics`, `/v1/logs`로 JSON을 보냅니다.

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
