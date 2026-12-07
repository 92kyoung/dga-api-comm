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
utils/logger/
├── index.ts                         # 외부 공개 API (여기서만 import)
├── logger.config.ts                 # 환경변수 → LoggerConfig
├── winston.config.ts                # Transport 구성 (Console / application / error)
├── app-logger.ts                    # AppLogger, NestLoggerAdapter, initLogger/closeLogger
├── logger.module.ts                 # 미들웨어 · 예외 필터 · TraceId 전파 일괄 등록
├── formats/
│   ├── standard.format.ts           # Schema 정규화 + 마스킹 (모든 출력 공통)
│   └── console.format.ts            # Nest 스타일 콘솔 출력
├── masking/
│   ├── masking.constants.ts         # 민감 필드 목록 ← 정책 변경 시 이 파일만 수정
│   └── mask.util.ts
├── trace/
│   └── trace-context.ts             # AsyncLocalStorage 기반 TraceId, W3C traceparent
├── http/
│   ├── trace.middleware.ts          # TraceId 생성/유지, 요청 단위 SpanId 발급, 응답 헤더 x-trace-id
│   ├── http-logger.middleware.ts    # 요청 처리 요약 로그 (http 필드)
│   ├── http-log.util.ts             # http 필드 생성 (remote_ip, method, path, query, status_code, duration_ms)
│   ├── all-exceptions.filter.ts     # HTTP 4xx/5xx → ERROR
│   └── trace-propagation.service.ts # HttpService 호출 시 TraceId 헤더 자동 첨부
└── docs/                            # 이 문서
```

`src/tracing.ts`(OpenTelemetry 초기화)는 `main.ts` 첫 줄에서 import 해야 하므로 이 폴더 밖에 있습니다. 모듈을 복사할 때 함께 가져가세요.

## 로그 처리 흐름

```
AppLogger.info(message, data)          Nest 내부 로그 (Logger, 프레임워크)
        │                                       │
        │                              NestLoggerAdapter
        ▼                                       │
  emit(): context, trace_id/span_id(현재 요청), stack 부착 ◄─┘
        │
        ▼
  Winston Logger
        │  standardFormat  ── Schema 정규화 + 마스킹 (1회, 모든 출력 공통)
        ├──────────────────────┬──────────────────────────┐
        ▼                      ▼                          ▼
  Console               application-*.log           error-*.log
  (Nest 스타일 텍스트)   (JSON Lines, LOG_LEVEL 이상)  (JSON Lines, error 만)
```

마스킹은 Transport 이전 단계에서 한 번만 적용되므로, 출력 경로에 따라 마스킹 결과가 달라지지 않습니다.

## 출력 및 보관

| 출력        | 포맷                                    | 위치                                   | 레벨             | 보관                      |
| ----------- | --------------------------------------- | -------------------------------------- | ---------------- | ------------------------- |
| Console     | Nest 스타일 텍스트 (색상, Pretty Print) | stdout                                 | `LOG_LEVEL`      | 런타임 환경에 따름        |
| Application | JSON Lines                              | `{LOG_DIR}/application-YYYY-MM-DD.log` | `LOG_LEVEL` 이상 | 14일, 20MB 로테이션, gzip |
| Error       | JSON Lines                              | `{LOG_DIR}/error-YYYY-MM-DD.log`       | `error`          | 30일, 20MB 로테이션, gzip |

- 파일명 날짜는 UTC 기준입니다. (`timestamp` 필드와 일치)
- ERROR 로그는 Application / Error 두 파일에 같은 내용으로 기록됩니다. Application 파일에서는 정상 흐름과 오류를 시간순으로, Error 파일에서는 오류만 빠르게 볼 수 있습니다.
- 로테이션 상태 파일은 `{LOG_DIR}/.audit/` 에 저장됩니다. 수집 대상에서 제외하세요.
- 운영(`NODE_ENV=production`)에서는 `LOG_LEVEL=debug` 를 지정해도 `info` 로 강제됩니다.

## 공개 API

`utils/logger` 내부 파일을 직접 import 하지 말고 `index.ts` 를 통해 사용합니다.

| 이름                                   | 용도                                                            |
| -------------------------------------- | --------------------------------------------------------------- |
| `AppLogger`                            | 서비스 코드에서 로그 작성                                       |
| `LoggerModule`                         | AppModule 에 import (미들웨어, 예외 필터, TraceId 전파)         |
| `initLogger`, `closeLogger`            | 부트스트랩 시 초기화 / 종료 시 flush                            |
| `NestLoggerAdapter`                    | Nest 프레임워크 로그를 공통 Schema 로 변환                      |
| `TraceContext`                         | 현재 TraceId 조회, 요청 외 작업에 TraceId 부여                  |
| `buildOutgoingTraceHeaders`            | axios / fetch 직접 호출, 메시지 발행 시 `traceparent` 헤더 생성 |
| `parseTraceparent`                     | 수신한 `traceparent` (메시지 헤더 등) 에서 traceId 추출         |
| `maskData`, `maskText`, `getKeyPolicy` | 로그 외 용도(예: 감사 로그 저장 전)로 마스킹이 필요할 때        |

## 범위 밖

- Transaction Log (DB 저장: `transaction`, `gas_bumping`)
- Access Log (로그인, 인증 성공/실패 이력)
- Loki / Grafana 수집 설정 (권장 사항만 [integration.md](./integration.md#loki-수집) 에 정리)
