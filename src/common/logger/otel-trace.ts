/**
 * OpenTelemetry 초기화.
 *
 * - 요청마다 Span(trace_id / span_id)을 만들고, 수신한 traceparent 를 이어받고,
 *   HttpService(axios)·http 로 다른 서비스를 호출할 때 traceparent 를 붙이는 일을 OTel 이 자동으로 한다.
 */
import type { Context } from '@opentelemetry/api';
import { OTLPLogExporter } from '@opentelemetry/exporter-logs-otlp-grpc';
import { OTLPMetricExporter } from '@opentelemetry/exporter-metrics-otlp-grpc';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-grpc';
import { ExpressInstrumentation } from '@opentelemetry/instrumentation-express';
import { HttpInstrumentation } from '@opentelemetry/instrumentation-http';
import {
  BatchLogRecordProcessor,
  type LogRecordProcessor,
  type ReadWriteLogRecord,
} from '@opentelemetry/sdk-logs';
import {
  PeriodicExportingMetricReader,
  type PushMetricExporter,
} from '@opentelemetry/sdk-metrics';
import { NodeSDK } from '@opentelemetry/sdk-node';
import {
  BatchSpanProcessor,
  type ReadableSpan,
  type Span,
  type SpanProcessor,
} from '@opentelemetry/sdk-trace';
import { isHealthCheckPath } from './log-policy';
import { SERVICE_NAME } from '../utils/service-name';

export type OtlpSignal = 'traces' | 'metrics' | 'logs';

/** 전송 설정 */
export interface OtlpExportConfig {
  /** Collector 주소 (예: http://otel-collector:4317). 비어 있으면 OTel 기본값 */
  endpoint?: string;
  traces?: boolean;
  metrics?: boolean;
  logs?: boolean;
}

/** 주소를 지정하지 않아 OTel 기본값으로 보내는 상태 */
export const OTLP_DEFAULT_ENDPOINT = 'default';

/** 신호별 현재 전송 주소 (기본값이면 OTLP_DEFAULT_ENDPOINT). undefined 면 전송하지 않음 */
const exportUrls: Record<OtlpSignal, string | undefined> = {
  traces: undefined,
  metrics: undefined,
  logs: undefined,
};

/** 현재 전송 처리기. undefined 면 전송하지 않음 */
let spanExporter: SpanProcessor | undefined;
let metricExporter: PushMetricExporter | undefined;
let logExporter: LogRecordProcessor | undefined;

/**
 * NodeSDK 는 시작 후 처리기를 추가·교체할 수 없으므로, 전송 대상을 나중에 바꿀 수 있는 것 하나씩을 고정으로 넣는다.
 * (Span 처리기가 하나도 없으면 trace_id 가 생기지 않는다)
 */
const switchableSpanProcessor: SpanProcessor = {
  onStart: (span: Span, parent: Context) => spanExporter?.onStart(span, parent),
  onEnd: (span: ReadableSpan) => spanExporter?.onEnd(span),
  forceFlush: () => spanExporter?.forceFlush() ?? Promise.resolve(),
  shutdown: () => spanExporter?.shutdown() ?? Promise.resolve(),
};

/** 주소가 없으면 네트워크 호출 없이 성공으로 처리한다 */
const switchableMetricExporter: PushMetricExporter = {
  export: (metrics, resultCallback) => {
    if (metricExporter) metricExporter.export(metrics, resultCallback);
    else resultCallback({ code: 0 }); // ExportResultCode.SUCCESS
  },
  forceFlush: () => metricExporter?.forceFlush() ?? Promise.resolve(),
  shutdown: () => metricExporter?.shutdown() ?? Promise.resolve(),
};

const switchableLogProcessor: LogRecordProcessor = {
  onEmit: (logRecord: ReadWriteLogRecord, context?: Context) =>
    logExporter?.onEmit(logRecord, context),
  forceFlush: () => logExporter?.forceFlush() ?? Promise.resolve(),
  shutdown: () => logExporter?.shutdown() ?? Promise.resolve(),
};

/** 'http://collector:4317/' → 'http://collector:4317'. 빈 값이면 undefined */
function toEndpoint(endpoint: string | undefined): string | undefined {
  return endpoint?.trim().replace(/\/+$/, '') || undefined;
}

/**
 * 신호의 전송 주소가 바뀌었으면 처리기를 새로 만들고 이전 것은 남은 데이터를 보낸 뒤 정리한다.
 * target: undefined = 전송 안 함, OTLP_DEFAULT_ENDPOINT = 주소 없이 생성 (OTel 기본값)
 */
function switchSignal(signal: OtlpSignal, target: string | undefined): boolean {
  if (exportUrls[signal] === target) return false;
  exportUrls[signal] = target;

  const options =
    target && target !== OTLP_DEFAULT_ENDPOINT ? { url: target } : {};
  let previous: { shutdown(): Promise<void> } | undefined;
  switch (signal) {
    case 'traces':
      previous = spanExporter;
      spanExporter = target
        ? new BatchSpanProcessor({ exporter: new OTLPTraceExporter(options) })
        : undefined;
      break;
    case 'metrics':
      previous = metricExporter;
      metricExporter = target ? new OTLPMetricExporter(options) : undefined;
      break;
    case 'logs':
      previous = logExporter;
      logExporter = target
        ? new BatchLogRecordProcessor({
            exporter: new OTLPLogExporter(options),
          })
        : undefined;
      break;
  }
  void previous?.shutdown().catch(() => undefined);
  return true;
}

/**
 * 신호별 전송 여부와 Collector 주소 변경. 꺼진(none) 신호는 보내지 않는다.
 * @returns 하나라도 바뀌었으면 true
 */
export function setOtlpExport(config: OtlpExportConfig): boolean {
  const endpoint = toEndpoint(config.endpoint) ?? OTLP_DEFAULT_ENDPOINT;
  let changed = false;
  for (const signal of ['traces', 'metrics', 'logs'] as const) {
    if (switchSignal(signal, config[signal] ? endpoint : undefined)) {
      changed = true;
    }
  }
  return changed;
}

/** 신호별 현재 전송 주소 (보내지 않으면 undefined) */
export function getOtlpExportUrls(): Readonly<
  Record<OtlpSignal, string | undefined>
> {
  return { ...exportUrls };
}

const sdk = new NodeSDK({
  serviceName: SERVICE_NAME,
  spanProcessors: [switchableSpanProcessor],
  // 지정하지 않으면 SDK 가 환경변수 기본값(localhost)으로 따로 전송하므로 직접 넣는다
  metricReaders: [
    new PeriodicExportingMetricReader({ exporter: switchableMetricExporter }),
  ],
  logRecordProcessors: [switchableLogProcessor],
  instrumentations: [
    new HttpInstrumentation({
      ignoreIncomingRequestHook: (req) => isHealthCheckPath(req.url),
    }),
    new ExpressInstrumentation(),
  ],
});
sdk.start();

/** 종료 시 남은 Span·메트릭·로그를 전송한다 */
export function shutdownTracing(): Promise<void> {
  return sdk.shutdown().catch(() => undefined);
}
process.once('SIGTERM', () => void shutdownTracing());
process.once('SIGINT', () => void shutdownTracing());
