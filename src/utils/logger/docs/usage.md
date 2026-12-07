# 로그 작성 가이드

## Schema

| 필드        | 필수 | 설명                                                                     | 형식                                               | 채워지는 방식                  |
| ----------- | ---- | ------------------------------------------------------------------------ | -------------------------------------------------- | ------------------------------ |
| `timestamp` | O    | UTC 기준 로그 발생 시각                                                  | String - ISO 8601 (예: `2026-12-07T09:30:15.123Z`) | 자동                           |
| `level`     | O    | 로그 레벨 (`error`, `warn`, `info`, `debug`)                             | String                                             | 호출한 메서드                  |
| `context`   | O    | 로그를 남긴 클래스 또는 모듈 이름                                        | String                                             | `new AppLogger(context)`       |
| `message`   | O    | 로그 메시지. 고정된 메시지를 사용하고 변수 및 업무 정보는 `data` 에 포함 | String                                             | 첫 번째 인자                   |
| `trace_id`  | △¹   | 서비스 간 요청 흐름을 추적하기 위한 ID                                   | String                                             | 자동                           |
| `span_id`   | △¹   | 하나의 요청 흐름 내 개별 작업을 식별하기 위한 ID                         | String                                             | 자동                           |
| `stack`     | △²   | 예외 발생 시 StackTrace                                                  | String                                             | `error()` 의 두 번째 인자      |
| `data`      | △    | 업무 및 상황 관련 구조화 데이터                                          | JSON Object                                        | 마지막 인자                    |
| `http`      | △    | HTTP 요청 관련 정보                                                      | JSON Object                                        | 공통 HTTP 미들웨어 / 예외 필터 |

¹ HTTP 요청, `TraceContext.run` / `runWithNewTrace` 안에서 남긴 로그에는 항상 포함됩니다. 서비스 기동 로그처럼 어떤 흐름에도 속하지 않는 로그에는 없습니다. (→ [tracing.md](./tracing.md))
² ERROR 레벨에서 예외 객체를 넘긴 경우에만 포함됩니다. HTTP 4xx 는 stack 을 남기지 않습니다.

필드 순서는 위 표 순서로 고정되며, 값이 없는 선택 필드는 출력되지 않습니다. 서비스 구분은 로그 필드가 아니라 수집 단계의 label(컨테이너/Job 이름)로 합니다. (→ [integration.md](./integration.md#로그-수집기-연동-참고))

### http

| 필드          | 필수 | 설명                            | 예시                |
| ------------- | ---- | ------------------------------- | ------------------- |
| `remote_ip`   | △    | 요청을 보낸 클라이언트 IP       | `192.168.0.10`      |
| `method`      | △    | HTTP Method                     | `POST`              |
| `path`        | △    | 요청 URI 경로 (쿼리스트링 제외) | `/api/v1/transfers` |
| `query`       | △    | Query Parameter. 없으면 생략    | `{"page":"1"}`      |
| `status_code` | △    | HTTP 응답 상태 코드             | `200`               |
| `duration_ms` | △    | 요청 처리 시간 (ms, 정수)       | `125`               |

- `http` 는 `HttpLogger`(요청 완료), `ExceptionFilter`(4xx/5xx) 가 자동으로 채웁니다. 서비스 코드에서 직접 넣지 않습니다.
- 하위 필드는 모두 선택입니다. 기본은 전부 기록하며, 서비스별로 `LOG_HTTP_EXCLUDE` 에 지정한 필드는 기록하지 않습니다. (예: `LOG_HTTP_EXCLUDE=remote_ip,query` → [integration.md](./integration.md#5-환경변수))
  - 전부 제외하면 `http` 필드 자체를 생략합니다.
  - `status_code`, `duration_ms` 는 장애 분석·응답 시간 모니터링에 쓰이므로 제외하지 않는 것을 권장합니다. (로그 레벨은 이 필드와 무관하게 응답 상태 코드로 결정됩니다)
- `query` 는 `data` 와 같은 마스킹 정책이 적용됩니다.
- 프록시/LB 뒤에서는 `remote_ip` 가 프록시 IP 로 찍히지 않도록 `app.set('trust proxy', ...)` 를 설정합니다. (→ [integration.md](./integration.md))
- **Request Body 전체는 기록하지 않습니다.** 필요한 업무 필드만 골라 `data` 에 기록하세요. (아래 규칙 2)

## 기본 사용법

```ts
import { AppLogger } from '../utils/logger';

@Injectable()
export class TransactionService {
  private readonly logger = new AppLogger(TransactionService.name);

  async submit(tx: Tx) {
    this.logger.info('Transaction submitted', {
      chainId: tx.chainId,
      txHash: tx.hash,
      signerType: tx.signerType,
    });
  }
}
```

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

HTTP 요청 완료 로그 (자동)

```json
{
  "timestamp": "2026-12-07T09:30:15.250Z",
  "level": "info",
  "context": "HttpLogger",
  "message": "HTTP request completed",
  "trace_id": "4bf92f3577b34da6a3ce929d0e0e4736",
  "span_id": "00f067aa0ba902b7",
  "http": {
    "remote_ip": "192.168.0.10",
    "method": "POST",
    "path": "/api/v1/transfers",
    "status_code": 200,
    "duration_ms": 125
  }
}
```

| 메서드         | 시그니처                        |
| -------------- | ------------------------------- |
| `debug`        | `debug(message, data?)`         |
| `info` / `log` | `info(message, data?)`          |
| `warn`         | `warn(message, data?)`          |
| `error`        | `error(message, error?, data?)` |

## 규칙

### 1. message 는 고정 문장, 업무 정보는 data

```ts
// X
this.logger.info(
  `[SingleHsmKeyProvisioner] Requesting key generation (${url}) — curve=${curve}, chain=${chain}`,
);

// O
this.logger.info('Requesting key generation', { curve, chain, role });
```

- 메시지에 변수를 넣지 않습니다. 같은 이벤트는 항상 같은 메시지가 나와야 검색·집계가 됩니다.
- `[ClassName]` 같은 접두어는 쓰지 않습니다. `context` 필드에 이미 있습니다.
- 메시지는 영어, 동사로 시작하거나 "명사 + 과거분사" 형태로 씁니다. (`Requesting key generation`, `Transaction submitted`, `Nonce reservation failed`)

### 2. data 에는 필요한 필드만 골라 넣기

Request Body 전체를 기록하지 않습니다. 필요한 업무 필드만 `data` 에 기록합니다.

```ts
// X - 구조가 정해지지 않은 객체, 요청 Body, Config 전체
this.logger.debug('Sign request', { body: req.body });
this.logger.info('Mapping loaded', { config: mappingConfig });

// O
this.logger.debug('Sign request received', {
  keyId: dto.keyId,
  chainId: dto.chainId,
  signerType: dto.signerType,
});
```

공통 마스킹이 있더라도 목록에 없는 필드명으로 민감정보가 들어갈 수 있습니다. 넣을 필드를 명시적으로 고르는 것이 1차 방어선입니다. (→ [masking.md](./masking.md))

### 3. 예외는 error 의 두 번째 인자로

```ts
try {
  await this.hsm.sign(digest);
} catch (err) {
  this.logger.error('HSM sign failed', err, { keyId, chainId });
  throw err;
}
```

- `stack` 은 최상위 필드로, 예외의 `name` / `message` 는 `data.error` 로 기록됩니다.
- `err.message` 를 메시지에 이어 붙이지 마세요. (`'HSM sign failed: ' + err.message` X)
- 예외를 다시 던진다면 컨트롤러까지 올라가 `AllExceptionsFilter` 가 한 번 더 기록합니다. 하위 계층에서는 업무 맥락(keyId 등)이 필요할 때만 기록하고, 단순 전달이라면 생략해도 됩니다.
- `error(message, { ... })` 처럼 Error 가 아닌 객체만 넘기면 `data` 로 처리됩니다.

### 4. 레벨 선택

| 레벨    | 기준                                        | 예                                              |
| ------- | ------------------------------------------- | ----------------------------------------------- |
| `error` | 요청/작업 실패, 예외, HTTP 4xx/5xx          | HSM 호출 실패, Tx 전송 실패                     |
| `warn`  | 주의가 필요하지만 복구된 상황               | 재시도 후 성공, Fallback 사용, Gas bumping 발생 |
| `info`  | 주요 업무·시스템 이벤트                     | Tx 제출, 키 생성 요청, 서비스 기동              |
| `debug` | 개발용 상세 정보 (운영에서는 기록되지 않음) | 중간 계산값, 외부 응답 요약                     |

HTTP 4xx/5xx 는 `AllExceptionsFilter` 가 자동으로 ERROR 를 남기므로 컨트롤러에서 따로 기록할 필요가 없습니다.

### 5. 반복 루프에서 info 남발 금지

배치/폴링 루프 안에서 건마다 `info` 를 남기면 로그량이 급증합니다. 건별 로그는 `debug`, 처리 결과 요약은 `info` 한 번으로 남깁니다.

```ts
this.logger.info('Pending transactions processed', {
  total,
  succeeded,
  failed,
  durationMs,
});
```

## 자동으로 남는 로그

| context           | message                  | 레벨    | 내용                                                                         |
| ----------------- | ------------------------ | ------- | ---------------------------------------------------------------------------- |
| `HttpLogger`      | `HTTP request completed` | info    | `http` (remote_ip, method, path, query, status_code, duration_ms). Body 없음 |
| `ExceptionFilter` | `HTTP request failed`    | error   | 4xx. `http` + `data` (errorName, reason). stack 없음                         |
| `ExceptionFilter` | `Unhandled exception`    | error   | 5xx 및 처리되지 않은 예외. `http` + `stack`, `data.error`                    |
| Nest 내부         | (프레임워크 메시지)      | 각 레벨 | `NestLoggerAdapter` 를 통해 같은 Schema 로 기록                              |

`ExceptionFilter` 는 로그만 남기고 **응답 Body 는 Nest 기본 형식 그대로** 둡니다. 클라이언트는 응답 헤더 `x-trace-id` 의 값으로 문의하면 됩니다.

```
HTTP/1.1 500 Internal Server Error
x-trace-id: 8f5368306d3c6b80eb7ce968b8143263

{ "statusCode": 500, "message": "Internal server error" }
```

- 5xx 응답에서는 내부 예외 메시지를 클라이언트에 노출하지 않습니다. (Nest 기본 동작)
- Express body-parser 에러(잘못된 JSON → 400, 용량 초과 → 413)도 응답 코드 그대로 4xx 로 기록됩니다.
- Nest 기본 `ExceptionsHandler` 로그는 남기지 않습니다. (같은 예외가 두 번 기록되지 않도록)
