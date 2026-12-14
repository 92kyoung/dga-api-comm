# Common Logger

서비스 공통 로그 모듈입니다. 「로그 관리 및 표준화 개선안」의 네 가지 항목을 구현합니다.

| 항목             | 내용                                               | 문서                               |
| ---------------- | -------------------------------------------------- | ---------------------------------- |
| Log Schema       | 모든 로그를 같은 필드, 같은 순서의 JSON 으로 기록  | [usage.md](./usage.md)             |
| Log Traceability | 요청마다 TraceId 를 부여하고 서비스 간 전파        | [tracing.md](./tracing.md)         |
| Log Routing      | Console / Application / Error 파일 분리, 보관 정책 | 아래 [출력 및 보관](#출력-및-보관) |
| Log Masking      | 모든 출력 경로에 공통 마스킹                       | [masking.md](./masking.md)         |

서비스에 처음 적용한다면 [integration.md](./integration.md) 부터 읽으세요.

## 폴더 구조

```
common/logger/
├── logger.ts                           # 로거 본체: 설정, AppLogger, NestLoggerAdapter, setupLogger/closeLogger
├── logger.module.ts                    # Nest 연동: 요청 로그 미들웨어·예외 필터 등록, app_configs 로그·OTel 설정 적용
├── winston.config.ts                   # 출력 형식(JSON Lines, Console) + 출력 대상(Transport)
├── http-log.middleware.ts              # 요청 로그 미들웨어(x-trace-id + 요청 완료 로그) + http 필드 생성
├── log-policy.ts                       # 로그 정책(마스킹 키워드, http·error 필드, 보관 기간) 기본값 + 헬스체크 판별(trace 제외용)
├── log-masking.ts                      # 마스킹 처리 + 에러 직렬화 (정책 값은 log-policy.ts)
├── otel-trace.ts                       # OpenTelemetry 초기화: TraceId 생성·수신·전파 + Span·메트릭·로그 OTLP 전송 (main.ts 첫 줄에서 import)
└── docs/                               # 이 문서

common/filters/http-exception.filter.ts # 예외 ERROR 로그 + 공통 에러 응답 (LoggerModule 이 등록, 함께 복사)
common/dto/api-response.dto.ts          # 공통 응답 형식 (ApiResponseDto / ApiErrorResponseDto)
common/utils/service-name.ts            # 서비스 이름 (package.json 의 name)
common/app-config/                      # (선택) app_configs 설정. 있으면 LOG_LEVEL, LOG_DIR, OTEL_* 를 여기서 읽음
config/log-policy.config.ts             # 서비스별 로그 정책 (공통 폴더 밖. 공통 모듈을 다시 복사해도 유지됨)
deploy/observability/                   # 로컬 데모용 Grafana/Loki/Tempo (저장소 루트, 서비스 복사 대상 아님)
deploy/trace-demo/                      # 로컬 데모용 컨테이너 2개 trace_id 전파 확인 (서비스 복사 대상 아님)
```

`otel-trace.ts` 는 http 계측 전에 로드돼야 하므로 `main.ts` 첫 줄에서 `import './common/logger/otel-trace'` 로 직접 import 합니다. (그래서 이 파일은 http / express / Nest 모듈을 import 하지 않습니다)

## 로그 처리 흐름

```
AppLogger.info(message, data)          Nest 내부 로그 (Logger, 프레임워크)
        │                                       │
        │                              NestLoggerAdapter
        ▼                                       │
  emit(): 공통 Schema 완성 + 마스킹 (1회, 모든 출력 공통) ◄─┘
          (service, context, trace_id/span_id(현재 요청), data, error, http)
        │
        ├─────────────────────────────────────────────────────────┐
        ▼                                                         ▼
  Winston Logger                                   OTel Logs API (OTEL_LOGS_EXPORTER=otlp 일 때 Collector 로 전송)
        ├──────────────────────┬──────────────────────────┐
        ▼                      ▼                          ▼
  Console               application-*.log           error-*.log
  (Nest 스타일 텍스트)   (JSON Lines, LOG_LEVEL 이상)  (JSON Lines, error 만)
```

마스킹은 출력 직전에 한 번만 적용되므로, 출력 경로(Console / 파일 / OTLP)에 따라 마스킹 결과가 달라지지 않습니다.

## 출력 및 보관

| 출력        | 포맷                                         | 위치                                   | 레벨             | 보관                      |
| ----------- | -------------------------------------------- | -------------------------------------- | ---------------- | ------------------------- |
| Console     | Nest 스타일 텍스트 (색상, 부가 필드는 한 줄) | stdout                                 | `LOG_LEVEL` 이상 | 런타임 환경에 따름        |
| Application | JSON Lines                                   | `{LOG_DIR}/application-YYYY-MM-DD.log` | `LOG_LEVEL` 이상 | 14일, 20MB 로테이션, gzip |
| Error       | JSON Lines                                   | `{LOG_DIR}/error-YYYY-MM-DD.log`       | `error`          | 30일, 20MB 로테이션, gzip |

- 파일명 날짜는 UTC 기준입니다. (`timestamp` 필드와 일치)
- ERROR 로그는 Application / Error 두 파일에 같은 내용으로 기록됩니다. Application 파일에서는 정상 흐름과 오류를 시간순으로, Error 파일에서는 오류만 빠르게 볼 수 있습니다.
- 로테이션 상태 파일은 `{LOG_DIR}/.<hash>-audit.json` 으로 저장됩니다. 수집 대상에서 제외하세요.
- `LOG_LEVEL`, `LOG_DIR`, `OTEL_*` 은 환경변수가 아니라 **app_configs** 에서 읽습니다. (→ [integration.md](./integration.md#5-설정))
  - `LOG_DIR` 만 재기동해야 반영되고, 나머지는 설정 재로딩 시 즉시 반영됩니다.
  - OTLP 전송(Span·메트릭·로그)은 기본 꺼짐(`none`)입니다. 꺼져 있어도 trace_id 생성·전파와 파일 로그는 그대로 동작합니다.
  - app_configs 로드 전(기동 초기)의 로그는 기본값으로 기록됩니다.
- 테스트(Jest) 실행 중에는 파일에 쓰지 않고 Console 에만 출력합니다.

## 공개 API

`index.ts` 는 두지 않으므로 각 파일에서 직접 import 합니다.

| 이름                         | 파일               | 용도                                                     |
| ---------------------------- | ------------------ | -------------------------------------------------------- |
| `AppLogger`                  | `logger.ts`        | 서비스 코드에서 로그 작성                                |
| `setupLogger`, `closeLogger` | `logger.ts`        | 부트스트랩 시 초기화 / 종료 시 flush                     |
| `NestLoggerAdapter`          | `logger.ts`        | Nest 프레임워크 로그를 공통 Schema 로 변환               |
| `LoggerModule`               | `logger.module.ts` | AppModule 에 import (요청 로그 미들웨어, 예외 필터)      |
| `maskData`, `maskText`       | `log-masking.ts`   | 로그 외 용도(예: 감사 로그 저장 전)로 마스킹이 필요할 때 |

## 로컬에서 로그·흐름 보기 (Grafana)

> **로컬 데모 전용입니다. 통합/운영 환경에는 포함하지 않습니다.** 로거 모듈은 Loki·Tempo 에 의존하지 않습니다. (OTLP 전송은 기본 꺼짐)

dga-api-comm 저장소의 [deploy/observability/](../../../../deploy/observability/) 로 Grafana + Loki(로그) + Tempo(흐름) 를 띄워 로그와 요청 흐름을 한 화면에서 확인합니다. (로컬 개발용)

```bash
# 1. 관측 환경 실행 (Grafana http://localhost:3001)
docker compose -f deploy/observability/docker-compose.yml up -d

# 2. 앱 실행 (Span 을 Tempo 로 전송)
# app_configs 에 OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4317, OTEL_TRACES_EXPORTER=otlp 등록 후
pnpm start:dev

# 3. 요청 보내기
curl http://localhost:3000/demo/chain
curl http://localhost:3000/demo/error

# 종료
docker compose -f deploy/observability/docker-compose.yml down
```

| 보고 싶은 것          | Grafana 에서                                                                            |
| --------------------- | --------------------------------------------------------------------------------------- |
| 로그                  | Explore → Loki → Code → `{service_name="dga-api-comm"}` → Run query                     |
| 특정 요청의 로그      | `{service_name="dga-api-comm"} \| trace_id="<응답 헤더 x-trace-id 값>"`                 |
| 요청 흐름 (Span 트리) | Explore → Tempo → Search → Service Name `dga-api-comm`, 또는 로그 상세의 **Trace** 링크 |
| 흐름 → 로그           | Tempo 의 Span 상세에서 **Logs for this span**                                           |

- 로그는 `logs/application-*.log` 를 Alloy 가 읽어 Loki 로 보냅니다. 관측 환경을 띄운 **이후** 기록된 로그만 수집합니다.
  - `OTEL_LOGS_EXPORTER=otlp` 로 OTLP 로 직접 보낼 수도 있습니다. Alloy 와 함께 켜면 같은 로그가 두 번 들어가므로 하나만 사용합니다.
- Span 은 OTel 이 약 5초 단위로 묶어 보내므로 Tempo 에 조금 늦게 나타납니다.
- `/health` 는 OTel 계측에서 제외되어 Tempo 에는 나오지 않습니다. (로그는 남음, trace_id 없음)
- Explore 는 처음 열면 빈 화면입니다. 데이터소스와 쿼리를 고르고 시간 범위(예: Last 1 hour)를 맞춘 뒤 실행해야 결과가 나옵니다.

## 범위 밖

- Transaction Log (DB 저장: `transaction`, `gas_bumping`)
- Access Log (로그인, 인증 성공/실패 이력)
- 로그 수집기·저장소 (Loki, Tempo, Grafana 등). 통합/운영 환경의 수집 방식은 인프라 정책을 따름. Loki 계열 사용 시 권장 사항만 [integration.md](./integration.md#로그-수집기-연동-참고) 에 정리
- [deploy/observability/](../../../../deploy/observability/) 의 Grafana/Loki/Tempo 구성은 로컬 데모 전용
