# TraceId 와 분산 추적

하나의 요청이 여러 서비스를 거칠 때, 모든 서비스가 같은 `trace_id` 로 로그를 남기도록 합니다.

| 로그 필드  | 의미                                            | 범위                            |
| ---------- | ----------------------------------------------- | ------------------------------- |
| `trace_id` | 서비스 간 요청 흐름 전체를 묶는 ID              | 모든 서비스에서 동일            |
| `span_id`  | 하나의 요청 흐름 안에서 개별 작업을 식별하는 ID | 서비스(요청 처리)마다 새로 발급 |

```
Client
  │  (헤더 없음)
  ▼
API Gateway ── traceId 생성: 4bf92f35...
  │  traceparent
  ▼
Wallet Service ── 같은 traceId 로 로그
  │  traceparent  (HttpService 가 자동 첨부)
  ▼
KMS Service ── 같은 traceId 로 로그
  │
  ▼
HSM Service
```

## 수신: TraceId 결정

`TraceMiddleware` 가 모든 요청에서 아래 순서로 TraceId 를 정합니다.

| 순위 | 출처                                   | 비고                                           |
| ---- | -------------------------------------- | ---------------------------------------------- |
| 1    | `traceparent` 헤더 (W3C Trace Context) | 형식이 맞지 않거나 traceId 가 전부 0 이면 무시 |
| 2    | OpenTelemetry 활성 Span                | `OTEL_ENABLED=true` 일 때만                    |
| 3    | 신규 생성                              | 32자리 hex (W3C traceId 와 같은 형식)          |

따라서 `trace_id` 는 항상 32자리 hex 이며, OTel 이 켜져 있으면 OTel trace ID 와 항상 같습니다.

**수신한 `x-trace-id` 헤더는 사용하지 않습니다.** 외부 입력 문자열이 `trace_id` 로 기록되는 것을 막고, 로그와 OTel(Tempo) 의 ID 가 어긋나지 않게 하기 위함입니다. 외부 클라이언트가 추적을 이어 붙이려면 `traceparent` 를 보내야 합니다.

결정된 TraceId 는

- 응답 헤더 `x-trace-id` 로 돌려주고 (성공/실패 모든 응답, 응답 Body 는 변경하지 않음),
- 요청 처리 중 남기는 모든 로그의 `trace_id` 에 자동으로 들어갑니다.

## SpanId

`TraceMiddleware` 는 요청마다 16자리 hex `span_id` 를 새로 발급합니다. 같은 요청 안의 로그는 같은 `span_id` 를 가지며, 하위 서비스를 호출할 때 `traceparent` 의 parent-id 로 전달됩니다.

| 상황                | `span_id`                                                              |
| ------------------- | ---------------------------------------------------------------------- |
| 기본 (OTel 비활성)  | 요청(또는 `TraceContext.run` / `runWithNewTrace`) 단위로 발급한 값     |
| `OTEL_ENABLED=true` | 로그 시점의 활성 Span ID (HTTP 서버 Span, Express/Nest 핸들러 Span 등) |

기본 설정에서는 **서비스 하나가 요청 하나를 처리하는 동안 `span_id` 가 하나**입니다. 로그만으로 추적할 때 `trace_id` 는 서비스 간 흐름 전체를, `span_id` 는 그 흐름 안에서 어느 서비스의 처리 구간인지를 구분합니다.

```
trace_id 4bf9...  span_id a1a1...  Wallet  (이 요청의 Wallet 로그는 모두 a1a1)
trace_id 4bf9...  span_id b2b2...  KMS     (KMS 로그는 모두 b2b2, traceparent 의 parent-id 는 a1a1)
```

OTel 을 켜면 같은 요청 안에서도 로그를 남긴 시점의 Span(미들웨어, 컨트롤러 핸들러 등)에 따라 `span_id` 가 달라집니다. 각 `span_id` 는 Tempo/Jaeger 의 Span 과 1:1 로 대응합니다. 요청 단위로 묶어 볼 때는 `trace_id` 를 사용합니다.

```ts
TraceContext.getSpanId(); // 현재 작업의 spanId, 요청 밖이면 undefined
```

## 요청 컨텍스트 유지

TraceId 는 `AsyncLocalStorage` 에 저장됩니다. `await`, `setTimeout`, Promise 체인 등 비동기 경계를 넘어도 같은 요청 안이라면 유지되므로, 서비스·리포지토리 계층에 TraceId 를 파라미터로 넘길 필요가 없습니다.

```ts
TraceContext.getTraceId(); // 현재 요청의 traceId, 요청 밖이면 undefined
```

### 컨텍스트가 끊기는 경우

| 상황                                                       | 조치                                                                                                                                          |
| ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| 이벤트 리스너 콜백 (`emitter.on(...)`, `res.on('finish')`) | `AsyncLocalStorage.bind(fn)` 으로 감싸서 등록                                                                                                 |
| 요청과 무관한 작업 (스케줄러, 배치, 큐 컨슈머)             | 아래 참고                                                                                                                                     |
| 메시지 큐로 다른 서비스에 전달                             | 발행 측에서 `buildOutgoingTraceHeaders()` 를 메시지 헤더/속성에 담고, 수신 측에서 `parseTraceparent` 로 꺼내 `TraceContext.run(traceId, ...)` |

### 요청 외 작업

```ts
@Cron('*/10 * * * * *')
async pollPending() {
  await TraceContext.runWithNewTrace(async () => {
    this.logger.info('Pending transaction polling started');
    // 이 안의 로그와 외부 호출은 모두 같은 traceId 를 사용
  });
}
```

큐 컨슈머처럼 발행 측이 TraceId 를 넘겨준 경우:

```ts
// 발행 측
await this.queue.publish(payload, { headers: buildOutgoingTraceHeaders() });

// 수신 측
const traceId =
  parseTraceparent(message.headers.traceparent) ?? generateTraceId();
await TraceContext.run(traceId, () => this.handle(message));
```

서비스 기동 로그처럼 어떤 흐름에도 속하지 않는 로그는 `trace_id` / `span_id` 없이 기록됩니다. (Schema 상 허용)

## 송신: 다른 서비스 호출

### HttpService (권장)

`LoggerModule` 이 export 하는 `HttpService` 를 쓰면 요청 인터셉터가 헤더를 자동으로 붙입니다.

```ts
constructor(private readonly http: HttpService) {}

await firstValueFrom(this.http.post(`${kmsUrl}/sign`, body)); // traceparent 자동 첨부
```

호출하는 쪽에서 같은 이름의 헤더를 직접 지정했다면 덮어쓰지 않습니다.

### axios / fetch 직접 사용

```ts
import { buildOutgoingTraceHeaders } from '../utils/logger';

await fetch(url, {
  headers: {
    ...buildOutgoingTraceHeaders(),
    'content-type': 'application/json',
  },
});
```

모듈별로 `HttpModule.register(...)` 를 따로 등록한 경우 그 인스턴스는 별도 axios 인스턴스이므로 자동 첨부가 되지 않습니다. 같은 방식으로 헤더를 병합하세요.

### 보내는 헤더

서비스 간 전파에는 **`traceparent` 하나만** 사용합니다.

| 헤더          | 값                                   |
| ------------- | ------------------------------------ |
| `traceparent` | `00-{traceId}-{현재 spanId}-{flags}` |

- 기본 (OTel 비활성): 요청 컨텍스트의 traceId / spanId 로 만듭니다. `HttpService` 호출에는 자동으로 붙고, axios·fetch 를 직접 쓰면 `buildOutgoingTraceHeaders()` 를 병합해야 합니다.
- `OTEL_ENABLED=true`: 현재 OTel Span 의 값을 사용합니다. http 모듈을 쓰는 클라이언트(axios 등)는 OTel 이 자동으로 붙이고, `fetch` 는 계측되지 않으므로 `buildOutgoingTraceHeaders()` 를 병합해야 합니다.
- `x-trace-id` 는 송신하지 않습니다. 클라이언트에게 돌려주는 **응답 헤더 전용**입니다.

## OpenTelemetry

`src/tracing.ts` 에서 초기화하며 **기본 비활성**입니다. 켜려면 `OTEL_ENABLED=true` 를 지정합니다.

trace_id / span_id 생성, 서비스 간 전파, 로그 기록은 **OTel 없이 로거 모듈이 수행**합니다. OTel 은 Span 을 OTel Collector 로 보내 Tempo/Jaeger 같은 트레이싱 화면에서 볼 환경이 있을 때만 켭니다. (현재 통합 환경에는 Collector 가 없으므로 끈 상태로 사용)

| 항목        | 내용                                                                               |
| ----------- | ---------------------------------------------------------------------------------- |
| 계측        | `http`, `express`, `@nestjs/core`                                                  |
| 전파        | W3C Trace Context (`traceparent`) + Baggage — NodeSDK 기본값                       |
| 전송        | `OTEL_EXPORTER_OTLP_ENDPOINT` 설정 시 OTLP/HTTP (예: `http://otel-collector:4318`) |
| 미전송 모드 | endpoint 가 없으면 Span 은 만들지만 내보내지 않음 (TraceId 생성/전파만)            |
| 제외        | `GET /health` 수신 요청                                                            |

OTel 이 켜져 있으면 로그의 `trace_id` / `span_id` 와 OTel trace ID / span ID 가 같습니다. Grafana 에서 Loki(로그) ↔ Tempo(Trace) 를 `trace_id` 로 연결할 수 있습니다.

### 동작 모드

1. **OTel 끔 (기본)**: 별도 설정 없음. `traceparent` 헤더 전파와 로그 파일만으로 trace_id / span_id 추적. 로그는 수집기를 통해 Grafana 등에서 `trace_id` 로 조회합니다.
2. **Collector 연동**: `OTEL_ENABLED=true` + `OTEL_EXPORTER_OTLP_ENDPOINT` 설정. 서비스 간 호출 관계와 구간별 처리 시간을 Tempo/Jaeger 에서 확인합니다.
3. **OTel 켜고 미전송**: `OTEL_ENABLED=true` 만 설정. Span 을 만들지만 내보내지 않습니다. 외부 라이브러리 호출까지 traceparent 를 자동 전파하려는 경우에만 의미가 있습니다.

모든 서비스가 같은 W3C 헤더를 쓰므로, 일부 서비스만 OTel 을 켜도 TraceId 는 끊기지 않습니다.
