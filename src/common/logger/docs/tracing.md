# TraceId 와 분산 추적

하나의 요청이 여러 서비스를 거칠 때, 모든 서비스가 같은 `trace_id` 로 로그를 남기도록 합니다.
TraceId 생성·수신·전파는 **OpenTelemetry(OTel)가 자동으로** 처리하고, 로거는 현재 OTel Span 의 값을 로그에 넣기만 합니다.

| 로그 필드  | 의미                                    | 값                      |
| ---------- | --------------------------------------- | ----------------------- |
| `trace_id` | 서비스 간 요청 흐름 전체를 묶는 ID      | 모든 서비스에서 동일    |
| `span_id`  | 흐름 안의 개별 작업(Span)을 식별하는 ID | 로그를 남긴 시점의 Span |

```
Client
  │  (헤더 없음)
  ▼
API Gateway ── traceId 생성: 4bf92f35...
  │  traceparent
  ▼
Wallet Service ── 같은 traceId 로 로그
  │  traceparent  (OTel 이 자동 첨부)
  ▼
KMS Service ── 같은 traceId 로 로그
```

## 설정

`main.ts` 첫 줄에서 `import './common/logger/otel-trace'` 로 OTel 을 시작합니다. (http/express 모듈보다 먼저 로드돼야 계측이 걸립니다)

| 항목     | 내용                                                                                                                                         |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| 계측     | `http`, `express`                                                                                                                            |
| 전파     | W3C Trace Context (`traceparent`) — NodeSDK 기본값                                                                                           |
| 전송     | OTLP gRPC. app_configs `OTEL_TRACES_EXPORTER=otlp` 일 때 `OTEL_EXPORTER_OTLP_ENDPOINT` 로 전송 (기본 꺼짐). 재로딩 시 즉시 반영 |
| 제외     | 헬스체크(`/health`, `/<prefix>/health`) 수신 요청 (Span 을 만들지 않으므로 이 요청의 로그에는 trace_id 가 없음)                              |
| 서비스명 | `package.json` 의 `name` (로그의 `service` 필드와 동일)                                                                                      |

Collector 가 없는 환경에서도 동작합니다. 전송을 꺼 두면(`none`, 기본값) 전송만 하지 않고, trace_id 생성·전파·로그 기록은 그대로 됩니다.

전송에 실패해도(Collector 주소 오류, Collector 중단 등) 기본으로는 아무 로그도 남지 않습니다. (OTel 기본 동작) 원인을 확인하려면 컨테이너 환경변수 `OTEL_LOG_LEVEL=warn` 을 넣고 재기동하면 OTel 이 콘솔에 내부 로그를 출력합니다.

같은 Collector 로 메트릭(`OTEL_METRICS_EXPORTER`)과 로그(`OTEL_LOGS_EXPORTER`)도 보낼 수 있습니다. 신호별로 따로 켜고 끕니다. (→ [integration.md](./integration.md#5-설정))

## 수신

- 요청에 `traceparent` 헤더가 있으면 그 traceId 를 이어받고, 없으면 새로 만듭니다.
- **`x-trace-id` 수신 헤더는 사용하지 않습니다.** 외부 클라이언트가 추적을 이어 붙이려면 `traceparent` 를 보내야 합니다.
- traceId 는 응답 헤더 `x-trace-id` 로 돌려줍니다. (성공/실패 모든 응답)
- 요청 처리 중 남기는 모든 로그의 `trace_id` / `span_id` 에 자동으로 들어갑니다.

같은 요청 안에서도 로그를 남긴 시점의 Span(HTTP 서버, Express 미들웨어 등)에 따라 `span_id` 가 달라질 수 있습니다. 요청 단위로 묶어 볼 때는 `trace_id` 를 사용합니다.

## 송신

`HttpService`(axios), `http` 모듈로 다른 서비스를 호출하면 OTel 이 `traceparent` 를 자동으로 붙입니다. 별도 코드가 필요 없습니다.

```ts
await firstValueFrom(this.http.post(`${kmsUrl}/sign`, body)); // traceparent 자동 첨부
```

`fetch`(undici) 는 계측 대상이 아니므로 직접 붙여야 합니다.

```ts
import { context, propagation } from '@opentelemetry/api';

const headers: Record<string, string> = {};
propagation.inject(context.active(), headers); // { traceparent: '00-...' }
await fetch(url, {
  headers: { ...headers, 'content-type': 'application/json' },
});
```

## 요청 외 작업 (스케줄러, 배치, 큐 컨슈머)

HTTP 요청 밖에서는 Span 이 없으므로 로그에 `trace_id` 가 없습니다. 작업 단위로 묶으려면 Span 을 직접 시작합니다.

```ts
import { trace } from '@opentelemetry/api';

const tracer = trace.getTracer('wallet-service');

@Cron('*/10 * * * * *')
async pollPending() {
  await tracer.startActiveSpan('pollPending', async (span) => {
    try {
      this.logger.info('Pending transaction polling started'); // 같은 trace_id
    } finally {
      span.end();
    }
  });
}
```

메시지 큐로 다른 서비스에 넘길 때:

```ts
import { context, propagation, trace } from '@opentelemetry/api';

// 발행 측: 현재 trace 정보를 메시지 헤더에 담는다
const headers: Record<string, string> = {};
propagation.inject(context.active(), headers);
await this.queue.publish(payload, { headers });

// 수신 측: 메시지 헤더에서 trace 를 이어받아 Span 을 시작한다
const parent = propagation.extract(context.active(), message.headers);
await context.with(parent, () =>
  tracer.startActiveSpan('handleMessage', async (span) => {
    try {
      await this.handle(message);
    } finally {
      span.end();
    }
  }),
);
```

서비스 기동 로그처럼 어떤 흐름에도 속하지 않는 로그는 `trace_id` / `span_id` 없이 기록됩니다. (Schema 상 허용)

## 로그 ↔ Trace 연결

로그의 `trace_id` / `span_id` 는 OTel trace ID / span ID 와 같습니다. Grafana 에서 Loki(로그) ↔ Tempo(Trace) 를 `trace_id` 로 연결할 수 있습니다.
