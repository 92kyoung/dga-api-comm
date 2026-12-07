/**
 * OpenTelemetry 초기화. main.ts 의 "첫 번째 import" 여야 http/express 모듈 계측이 적용된다.
 *
 * - 기본 비활성. OTEL_ENABLED=true 일 때만 동작
 *   (trace_id / span_id 생성·전파·로그 기록은 OTel 없이 로거 모듈이 수행한다.
 *    OTel 은 Span 을 OTel Collector 로 보내 Tempo/Jaeger 에서 볼 환경이 있을 때만 켠다)
 * - W3C Trace Context(traceparent) 로 서비스 간 추적 정보를 전파 (NodeSDK 기본 propagator)
 * - OTEL_EXPORTER_OTLP_ENDPOINT 가 있으면 OTLP/HTTP 로 Span 전송 (예: http://otel-collector:4318)
 *   없으면 Span 은 내보내지 않고 traceId 생성/전파만 수행한다.
 * - 로그의 trace_id 는 OTel trace ID 와 동일하게 기록되어, 트레이싱 백엔드가 있는 환경에서는 로그-Trace 연계가 가능하다.
 */
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { ExpressInstrumentation } from '@opentelemetry/instrumentation-express';
import { HttpInstrumentation } from '@opentelemetry/instrumentation-http';
import { NestInstrumentation } from '@opentelemetry/instrumentation-nestjs-core';
import { NodeSDK, type NodeSDKConfiguration } from '@opentelemetry/sdk-node';
// index.ts 가 아닌 파일을 직접 import: index 는 http 관련 모듈을 로드하므로 계측 전에 불러오면 안 된다.
import { resolveServiceName } from './utils/logger/logger.config';

type SpanProcessor = NonNullable<
  NodeSDKConfiguration['spanProcessors']
>[number];

/**
 * 미전송 모드용 Processor. Span 은 생성(span_id 발급, 전파)하되 어디에도 내보내지 않는다.
 * NodeSDK 는 spanProcessors 가 빈 배열이면 TracerProvider 를 등록하지 않아
 * 실제 Span 이 만들어지지 않으므로(상위 서비스의 spanId 가 그대로 노출됨) 빈 Processor 를 하나 넣는다.
 */
const noopSpanProcessor: SpanProcessor = {
  onStart: () => undefined,
  onEnd: () => undefined,
  forceFlush: () => Promise.resolve(),
  shutdown: () => Promise.resolve(),
};

if (process.env.OTEL_ENABLED === 'true') {
  const exportEnabled = !!(
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT ??
    process.env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT
  );

  const sdk = new NodeSDK({
    serviceName: resolveServiceName(), // 로그의 서비스 이름과 동일
    ...(exportEnabled
      ? { traceExporter: new OTLPTraceExporter() }
      : { spanProcessors: [noopSpanProcessor] }),
    instrumentations: [
      new HttpInstrumentation({
        ignoreIncomingRequestHook: (req) => req.url === '/health',
      }),
      new ExpressInstrumentation(),
      new NestInstrumentation(),
    ],
  });
  sdk.start();

  const shutdown = () => {
    sdk.shutdown().catch(() => undefined);
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}
