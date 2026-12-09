/**
 * OpenTelemetry 초기화.
 *
 * - 요청마다 Span(trace_id / span_id)을 만들고, 수신한 traceparent 를 이어받고,
 *   HttpService(axios)·http 로 다른 서비스를 호출할 때 traceparent 를 붙이는 일을 OTel 이 자동으로 한다.
 */
import { readFileSync } from 'node:fs';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { ExpressInstrumentation } from '@opentelemetry/instrumentation-express';
import { HttpInstrumentation } from '@opentelemetry/instrumentation-http';
import { NestInstrumentation } from '@opentelemetry/instrumentation-nestjs-core';
import { NodeSDK } from '@opentelemetry/sdk-node';

/** 서비스 이름. 로그(logger.ts 의 resolveServiceName)와 같은 규칙 */
// function serviceName(): string {
//   if (process.env.SERVICE_NAME) return process.env.SERVICE_NAME;
//   if (process.env.npm_package_name) return process.env.npm_package_name;
//   try {
//     const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as {
//       name?: string;
//     };
//     if (pkg.name) return pkg.name;
//   } catch {
//     // package.json 이 없으면 기본값
//   }
//   return 'unknown-service';
// }

const sdk = new NodeSDK({
  serviceName: 'service-name',
  traceExporter: new OTLPTraceExporter(),
  instrumentations: [
    new HttpInstrumentation({
      ignoreIncomingRequestHook: (req) => req.url === '/health',
    }),
    new ExpressInstrumentation(),
    new NestInstrumentation(),
  ],
});
sdk.start();

/** 종료 시 남은 Span 을 전송한다 */
export function shutdownTracing(): Promise<void> {
  return sdk.shutdown().catch(() => undefined);
}
process.once('SIGTERM', () => void shutdownTracing());
process.once('SIGINT', () => void shutdownTracing());
