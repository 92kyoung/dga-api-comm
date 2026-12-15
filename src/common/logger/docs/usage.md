# 로그 작성 가이드

## Schema

| 필드        | 필수 | 설명                                                                     | 형식                                               | 채워지는 방식                                       |
| ----------- | ---- | ------------------------------------------------------------------------ | -------------------------------------------------- | --------------------------------------------------- |
| `timestamp` | O    | UTC 기준 로그 발생 시각                                                  | String - ISO 8601 (예: `2026-12-07T09:30:15.123Z`) | 자동                                                |
| `level`     | O    | 로그 레벨 (`error`, `warn`, `info`, `debug`)                             | String                                             | 호출한 메서드                                       |
| `service`   | O    | 서비스 이름 (`package.json` 의 `name`)                                   | String                                             | 자동                                                |
| `context`   | O    | 로그를 남긴 클래스 또는 모듈 이름                                        | String                                             | `new AppLogger(context)`                            |
| `message`   | O    | 로그 메시지. 고정된 메시지를 사용하고 변수 및 업무 정보는 `data` 에 포함 | String                                             | 첫 번째 인자                                        |
| `trace_id`  | △¹   | 서비스 간 요청 흐름을 추적하기 위한 ID                                   | String                                             | 자동                                                |
| `span_id`   | △¹   | 하나의 요청 흐름 내 개별 작업을 식별하기 위한 ID                         | String                                             | 자동                                                |
| `data`      | △    | 업무 및 상황 관련 구조화 데이터                                          | JSON Object                                        | 마지막 인자                                         |
| `error`     | △²   | 예외 정보 `{ type, message, code?, stack? }`                             | JSON Object                                        | `error()` 의 두 번째 인자, `warn()` 의 세 번째 인자 |
| `http`      | △    | HTTP 요청 관련 정보                                                      | JSON Object                                        | 공통 HTTP 미들웨어 / 예외 필터                      |

¹ HTTP 요청(또는 직접 시작한 OTel Span) 안에서 남긴 로그에는 항상 포함됩니다. 서비스 기동 로그처럼 어떤 흐름에도 속하지 않는 로그에는 없습니다. (→ [tracing.md](./tracing.md))
² 예외 객체를 넘긴 경우에만 포함됩니다. `stack` 은 HTTP 5xx 및 처리되지 않은 예외에서만 기록하고, HTTP 4xx 는 남기지 않습니다. 기록할 하위 필드는 로그 정책 `error.excludeFields` 로 줄일 수 있습니다. (→ [masking.md](./masking.md#정책-변경))

필드 순서는 위 표 순서로 고정되며, 값이 없는 선택 필드는 출력되지 않습니다. Console 출력에서는 `service` 를 필드 대신 줄 앞 prefix 로 표시합니다.

### error

| 필드      | 필수 | 설명                                                                 | 예시                             |
| --------- | ---- | -------------------------------------------------------------------- | -------------------------------- |
| `type`    | O    | 예외 클래스 이름                                                     | `BadRequestException`, `Error`   |
| `message` | O    | 예외 메시지 (마스킹 적용)                                            | `HSM timeout`                    |
| `code`    | △    | HTTP 예외는 응답의 `error.code` 와 같은 값, 그 외 예외는 원래 `code` | `VALIDATION_ERROR`, `ETIMEDOUT`  |
| `stack`   | △    | StackTrace (마스킹 적용)                                             | `Error: HSM timeout\n    at ...` |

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
- `query` 는 Query Parameter 가 있을 때만 기록합니다. Body 는 기록하지 않습니다.
- `query` 는 `data` 와 같은 마스킹 정책이 적용됩니다.
- 프록시/LB 뒤에서는 `remote_ip` 가 프록시 IP 로 찍히지 않도록 `app.set('trust proxy', ...)` 를 설정합니다. (→ [integration.md](./integration.md))
- **Request Body 전체는 기록하지 않습니다.** 필요한 업무 필드만 골라 `data` 에 기록하세요. (아래 규칙 2)

## 기본 사용법

```ts
import { AppLogger } from '../common/logger/logger';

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
  "service": "wallet",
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
  "service": "wallet",
  "context": "HttpLogger",
  "message": "HTTP request completed",
  "trace_id": "4bf92f3577b34da6a3ce929d0e0e4736",
  "span_id": "00f067aa0ba902b7",
  "http": {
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
| `warn`         | `warn(message, data?, error?)`  |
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

- 예외는 `error` 필드(`type`, `message`, `code`, `stack`)로 기록됩니다.
- `err.message` 를 메시지에 이어 붙이지 마세요. (`'HSM sign failed: ' + err.message` X)
- 예외를 다시 던진다면 컨트롤러까지 올라가 `HttpExceptionFilter` 가 한 번 더 기록합니다. 하위 계층에서는 업무 맥락(keyId 등)이 필요할 때만 기록하고, 단순 전달이라면 생략해도 됩니다.
- `error(message, { ... })` 처럼 Error 가 아닌 객체만 넘기면 `data` 로 처리됩니다.
- 처리하고 넘어가는 오류(재시도 후 성공, Fallback 사용 등)는 `warn(message, data, err)` 로 남깁니다. 예외는 같은 `error` 필드로 기록됩니다.

```ts
this.logger.warn('Primary signer failed, using fallback', { keyId }, err);
```

### 4. 레벨 선택

| 레벨    | 기준                                        | 예                                              |
| ------- | ------------------------------------------- | ----------------------------------------------- |
| `error` | 요청/작업 실패, 예외, HTTP 4xx/5xx          | HSM 호출 실패, Tx 전송 실패                     |
| `warn`  | 주의가 필요하지만 복구된 상황               | 재시도 후 성공, Fallback 사용, Gas bumping 발생 |
| `info`  | 주요 업무·시스템 이벤트                     | Tx 제출, 키 생성 요청, 서비스 기동              |
| `debug` | 개발용 상세 정보 (운영에서는 기록되지 않음) | 중간 계산값, 외부 응답 요약                     |

HTTP 4xx/5xx 는 `HttpExceptionFilter` 가 자동으로 ERROR 를 남기므로 컨트롤러에서 따로 기록할 필요가 없습니다.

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

| context           | message                  | 레벨         | 내용                                                                          |
| ----------------- | ------------------------ | ------------ | ----------------------------------------------------------------------------- |
| `HttpLogger`      | `HTTP request completed` | info / error | `http`. 2xx/3xx 는 info, 예외 없이 4xx/5xx 로 응답하면 error. Body 없음       |
| `ExceptionFilter` | `HTTP request failed`    | error        | 4xx. `http` + `error`(stack 없음). Validation 오류는 `data.validation_errors` |
| `ExceptionFilter` | `Unhandled exception`    | error        | 5xx 및 처리되지 않은 예외. `http` + `error`(stack 포함)                       |
| Nest 내부         | (프레임워크 메시지)      | 각 레벨      | `NestLoggerAdapter` 를 통해 같은 Schema 로 기록                               |

- 요청당 로그는 1건입니다. `ExceptionFilter` 가 기록한 요청은 `HttpLogger` 가 완료 로그를 다시 남기지 않습니다.
- 기본은 모든 요청을 기록합니다. 헬스체크 등 정상 응답 로그를 빼려면 로그 정책 `http.excludePaths` 에 경로를 넣습니다. (→ [masking.md](./masking.md#정책-변경))
- Nest 기본 `ExceptionsHandler` 로그는 남기지 않습니다. (같은 예외가 두 번 기록되지 않도록)

`ExceptionFilter` 는 로그를 남기고 공통 에러 응답(`ApiErrorResponseDto`)을 반환합니다. 응답 형식과 에러 코드 결정 기준은 [integration.md](./integration.md#에러-응답-형식) 를 참고하세요. 클라이언트는 응답 헤더 `x-trace-id` 의 값으로 문의하면 됩니다.
