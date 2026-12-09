/**
 * OpenTelemetry 초기화.
 *
 * - 요청마다 Span(trace_id / span_id)을 만들고, 수신한 traceparent 를 이어받고,
 *   HttpService(axios)·http 로 다른 서비스를 호출할 때 traceparent 를 붙이는 일을 OTel 이 자동으로 한다.
 */
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { ExpressInstrumentation } from '@opentelemetry/instrumentation-express';
import { HttpInstrumentation } from '@opentelemetry/instrumentation-http';
import { NodeSDK } from '@opentelemetry/sdk-node';
import { isHealthCheckPath } from './utils/is-health-check';
import { SERVICE_NAME } from '../utils/service-name';

const sdk = new NodeSDK({
  serviceName: SERVICE_NAME,
  traceExporter: new OTLPTraceExporter(),
  instrumentations: [
    new HttpInstrumentation({
      ignoreIncomingRequestHook: (req) => isHealthCheckPath(req.url),
    }),
    new ExpressInstrumentation(),
  ],
});
sdk.start();

/** 종료 시 남은 Span 을 전송한다 */
export function shutdownTracing(): Promise<void> {
  return sdk.shutdown().catch(() => undefined);
}
process.once('SIGTERM', () => void shutdownTracing());
process.once('SIGINT', () => void shutdownTracing());
