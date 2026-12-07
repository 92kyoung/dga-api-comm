# dga-api-comm

DGA API 서비스(wallet, tx-manager, mpc, single-hsm 등)의 **공통 표준 모음**과 레퍼런스 구현입니다. (pnpm · Node 26 · NestJS 11)

각 표준은 `src/utils/<표준>/` 폴더 하나에 독립적으로 들어 있어, **폴더째 복사해** 각 서비스에 적용합니다. 상세 문서는 폴더와 함께 복사되도록 각 표준의 `docs/` 안에 있습니다.

## 표준 목록

| 표준              | 내용                                                  | 코드                                                                     | 문서                                    | 데모                                |
| ----------------- | ----------------------------------------------------- | ------------------------------------------------------------------------ | --------------------------------------- | ----------------------------------- |
| [Logger](#logger) | 로그 Schema, trace_id/span_id 추적, 출력·보관, 마스킹 | [src/utils/logger](src/utils/logger/) + [src/tracing.ts](src/tracing.ts) | [docs](src/utils/logger/docs/README.md) | [src/demo/logger](src/demo/logger/) |

## 실행

```bash
pnpm install
cp .env.example .env   # 필요 시 수정
pnpm start:dev

pnpm test       # 단위 테스트 (각 표준 폴더의 *.spec.ts)
pnpm test:e2e   # e2e 테스트 (test/<표준>.e2e-spec.ts)
```

## 프로젝트 구조

```
src/
├── main.ts                  # 부트스트랩 (tracing → initLogger → NestFactory)
├── app.module.ts            # 각 표준 모듈 + DemoModule 등록
├── tracing.ts               # OpenTelemetry 초기화 (Logger 표준의 일부, main.ts 첫 줄에서 import)
├── utils/
│   └── logger/              # [표준] Logger
│       ├── index.ts         #   공개 API (외부에서는 여기서만 import)
│       ├── logger.module.ts #   Nest 모듈
│       ├── docs/            #   표준 문서
│       └── ...
└── demo/
    ├── demo.module.ts       # 표준별 데모 API 등록
    └── logger/              # Logger 데모 API
test/
└── logger.e2e-spec.ts       # Logger e2e
observability/               # 로컬 Grafana (Loki + Tempo) — Logger 확인용
```

## 새 표준 추가 규칙

다른 표준(예: 에러 코드, 응답 형식, 설정 검증 등)을 추가할 때 아래 형태를 맞춥니다. 서비스에 복사해 갈 때 폴더 하나만 가져가면 되도록 하기 위함입니다.

| 항목        | 위치 / 규칙                                                                                              |
| ----------- | -------------------------------------------------------------------------------------------------------- |
| 코드        | `src/utils/<name>/` 폴더 하나에 모두 둔다                                                                |
| 공개 API    | `src/utils/<name>/index.ts`. 다른 표준이나 서비스 코드는 이 파일로만 import (내부 파일 직접 import 금지) |
| Nest 모듈   | `src/utils/<name>/<name>.module.ts` → `app.module.ts` 에 등록                                            |
| 문서        | `src/utils/<name>/docs/README.md` (개요·공개 API), `docs/integration.md` (서비스 적용 절차)              |
| 단위 테스트 | 같은 폴더의 `*.spec.ts`                                                                                  |
| e2e 테스트  | `test/<name>.e2e-spec.ts`                                                                                |
| 데모 API    | `src/demo/<name>/` → `demo.module.ts` 에 등록                                                            |
| 환경변수    | `.env.example` 에 `# COMM-<NAME>` 구역으로 추가                                                          |
| 이 README   | [표준 목록](#표준-목록) 에 행 추가, 아래에 `## <Name>` 섹션 추가                                         |

---

## Logger

「로그 관리 및 표준화 개선안」의 구현입니다. 상세 문서는 [src/utils/logger/docs](src/utils/logger/docs/README.md) 에 있습니다.

| 문서                                                   | 내용                                              |
| ------------------------------------------------------ | ------------------------------------------------- |
| [README.md](src/utils/logger/docs/README.md)           | 구조, 처리 흐름, 출력·보관 정책, 공개 API         |
| [integration.md](src/utils/logger/docs/integration.md) | 서비스 적용 절차, 환경변수, Docker, Loki 수집     |
| [usage.md](src/utils/logger/docs/usage.md)             | 로그 작성 규칙과 예시                             |
| [masking.md](src/utils/logger/docs/masking.md)         | 마스킹 정책, 필드 매칭 규칙, 한계, 정책 변경 방법 |
| [tracing.md](src/utils/logger/docs/tracing.md)         | TraceId 결정·전파, 요청 외 작업, OpenTelemetry    |

### 데모 API

| API               | 확인 내용                                                              |
| ----------------- | ---------------------------------------------------------------------- |
| `POST /demo/sign` | digest / signature / publicKey 부분 마스킹, privateKey 등 `[REDACTED]` |
| `GET /demo/chain` | 하위 서비스 호출 시 동일 traceId 전파                                  |
| `GET /demo/error` | 5xx ERROR + stack, 예외 메시지 내 민감정보 마스킹                      |

### 로그·흐름을 화면으로 보기 (Grafana)

로컬에 Grafana + Loki(로그) + Tempo(흐름) 를 띄워 로그와 요청 흐름을 한 화면에서 확인합니다. 설정은 [observability/](observability/) 에 있습니다.

```bash
# 1. 관측 환경 실행 (Grafana http://localhost:3001)
docker compose -f observability/docker-compose.yml up -d

# 2. 앱 실행 (Span 을 Tempo 로 전송)
OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318 pnpm start:dev

# 3. 요청 보내기
curl http://localhost:3000/demo/chain
curl http://localhost:3000/demo/error

# 종료
docker compose -f observability/docker-compose.yml down
```

| 보고 싶은 것          | Grafana 에서                                                                            |
| --------------------- | --------------------------------------------------------------------------------------- |
| 로그                  | Explore → Loki → Code → `{service_name="dga-api-comm"}` → Run query                     |
| 특정 요청의 로그      | `{service_name="dga-api-comm"} \| trace_id="<응답 헤더 x-trace-id 값>"`                 |
| 요청 흐름 (Span 트리) | Explore → Tempo → Search → Service Name `dga-api-comm`, 또는 로그 상세의 **Trace** 링크 |
| 흐름 → 로그           | Tempo 의 Span 상세에서 **Logs for this span**                                           |

- 로그는 `logs/application-*.log` 를 Alloy 가 읽어 Loki 로 보냅니다. 관측 환경을 띄운 **이후** 기록된 로그만 수집합니다.
- Span 은 OTel 이 약 5초 단위로 묶어 보내므로 Tempo 에 조금 늦게 나타납니다.
- `/health` 는 OTel 계측에서 제외되어 Tempo 에는 나오지 않습니다. (로그는 남음)

### 기존 서비스에 적용하기

상세 절차는 [integration.md](src/utils/logger/docs/integration.md) 를 따릅니다. 요약:

1. `src/utils/logger`, `src/tracing.ts`를 복사합니다.
2. 의존성을 추가합니다. (NestJS 버전별 `nest-winston`, `@nestjs/axios` 버전은 integration.md 참고)
3. `main.ts`의 첫 줄에 `import './tracing';`을 넣고, `initLogger()` 호출 뒤 `NestFactory.create(AppModule, { logger: new NestLoggerAdapter() })`로 앱을 생성합니다.
4. `AppModule`에 `LoggerModule`을 import합니다. 기존 `WinstonModule.forRoot(...)` 설정은 제거합니다.
5. 운영에서는 `SERVICE_NAME` 환경변수를 설정합니다. (미설정 시 `package.json`의 `name`)

### 로그 작성 규칙

```ts
private readonly logger = new AppLogger(TransactionService.name);

// O: 고정 메시지 + 필요한 필드만 data 로
this.logger.info('Transaction submitted', { chainId, txHash, signerType });
this.logger.error('Transaction submit failed', err, { chainId, keyId });

// X: 메시지에 변수 포함 / Body·Config 전체 기록
this.logger.info(`Submitted ${txHash} on ${chainId}`);
this.logger.debug('Request', { body: req.body });
```

출력 (application-YYYY-MM-DD.log, JSON Lines)

```json
{
  "timestamp": "2026-12-07T09:30:15.123Z",
  "level": "info",
  "context": "TransactionService",
  "message": "Transaction submitted",
  "trace_id": "4bf92f3577b34da6a3ce929d0e0e4736",
  "span_id": "00f067aa0ba902b7",
  "data": { "chainId": 80002, "txHash": "0x1234...", "signerType": "MPC" }
}
```

- `@nestjs/common`의 `Logger`도 동작합니다. 다만 `data`를 넘길 수 없으므로 새 코드는 `AppLogger`를 사용합니다.
- 요청과 무관한 배치/스케줄러/메시지 컨슈머는 `TraceContext.runWithNewTrace(() => ...)`로 감싸면 traceId가 부여됩니다.
- `HttpService`를 쓰지 않고 axios·fetch를 직접 쓰는 경우 `buildOutgoingTraceHeaders()`를 요청 헤더에 병합합니다.

### 정책 요약

| 항목               | 구현                                                                                                                                                    |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Schema             | `timestamp, level, context, message, trace_id?, span_id?, stack?, data?, http?` 순서 고정. Schema 외 필드는 `data`로 이동                               |
| HTTP               | `http: { remote_ip, method, path, query?, status_code, duration_ms }`. 요청 완료/예외 로그에 자동 기록                                                  |
| 파일               | application: `LOG_LEVEL` 이상, 14일 / error: error만, 30일. 20MB 로테이션, gzip, UTC 날짜                                                               |
| 레벨               | 운영(`NODE_ENV=production`)은 debug를 지정해도 info로 강제                                                                                              |
| TraceId            | `traceparent` > OTel 활성 Span > 신규 생성(32 hex). 서비스 간 전파는 `traceparent`만 사용. `x-trace-id`는 응답 헤더 전용. API 응답 Body는 변경하지 않음 |
| 마스킹 – 기록 금지 | 필드명에 privateKey, seed, mnemonic, keyShare, apiKey, authorization, password, secret 등이 **포함**되면 `[REDACTED]`                                   |
| 마스킹 – 부분      | 필드명이 signature, signedTx, rawTransaction, publicKey, digest 등으로 **끝나면** `앞 10자...(len=N)`                                                   |
| 마스킹 – 문자열    | message, stack, 문자열 값에서 `key=value`, `"key":"value"`, `Bearer xxx`, 128자 이상 hex를 마스킹                                                       |
| Body               | Request Body 전체는 기록하지 않음. 필요한 업무 필드만 `data`에 기록                                                                                     |

필드명은 대소문자와 `-`, `_`를 무시하고 비교합니다. (`x-api-key` = `X_API_KEY` = `xApiKey`)

#### 알려진 한계

- 문자열 마스킹은 필드명이 함께 나오는 경우만 잡습니다. 이름 없이 단독으로 쓰인 64자 hex는 tx hash와 구분할 수 없어 마스킹하지 않습니다. 따라서 private key를 메시지에 직접 넣지 않는 규칙은 여전히 필요합니다.
- Transaction Log(DB)와 Access Log는 이 모듈의 범위 밖입니다. (개선안 6.2-6)

### Loki 연계

Docker 이미지는 `LOG_DIR=/app/logs`를 볼륨으로 노출합니다. Promtail/Grafana Alloy에서 `/app/logs/*.log`를 수집할 때 JSON stage로 `level`, `context`와 수집기에서 부여한 `service_name`만 label로 쓰고, `trace_id`·`span_id`는 label이 아닌 structured metadata로 두는 것을 권장합니다. (카디널리티 이유) 예시 설정은 [observability/alloy/config.alloy](observability/alloy/config.alloy) 를 참고하세요.
