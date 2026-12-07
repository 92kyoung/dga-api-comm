import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes } from 'node:crypto';
import { isSpanContextValid, trace } from '@opentelemetry/api';

/**
 * 클라이언트에게 traceId 를 알려주는 "응답" 전용 헤더 (사람이 보기 쉬운 단일 값).
 * 서비스 간 전파(수신/송신)에는 사용하지 않는다. 전파는 traceparent 로만 한다.
 */
export const TRACE_ID_HEADER = 'x-trace-id';
/** W3C Trace Context 표준 헤더. 서비스 간 traceId 전파에 사용 */
export const TRACEPARENT_HEADER = 'traceparent';

interface TraceStore {
  traceId: string;
  /** 현재 서비스에서 처리 중인 작업(요청) 단위 ID */
  spanId: string;
}

const storage = new AsyncLocalStorage<TraceStore>();

const TRACEPARENT_REGEX =
  /^([0-9a-f]{2})-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/;
const INVALID_TRACE_ID = '0'.repeat(32);

export const generateTraceId = (): string => randomBytes(16).toString('hex');
export const generateSpanId = (): string => randomBytes(8).toString('hex');

/** W3C traceparent 헤더에서 traceId 추출. 형식(00-{32hex}-{16hex}-{2hex})이 맞지 않으면 undefined */
export function parseTraceparent(header: unknown): string | undefined {
  if (typeof header !== 'string') return undefined;
  const m = TRACEPARENT_REGEX.exec(header.trim().toLowerCase());
  if (!m || m[1] === 'ff' || m[2] === INVALID_TRACE_ID) return undefined;
  return m[2];
}

function getOtelSpanContext() {
  const ctx = trace.getActiveSpan()?.spanContext();
  return ctx && isSpanContextValid(ctx) ? ctx : undefined;
}

/** OpenTelemetry 가 활성화되어 있고 현재 유효한 Span 이 있으면 그 traceId */
export function getOtelTraceId(): string | undefined {
  return getOtelSpanContext()?.traceId;
}

/** OpenTelemetry 가 활성화되어 있고 현재 유효한 Span 이 있으면 그 spanId */
export function getOtelSpanId(): string | undefined {
  return getOtelSpanContext()?.spanId;
}

export const TraceContext = {
  /**
   * 주어진 traceId 컨텍스트 안에서 fn 실행 (HTTP 요청, 메시지 컨슈머, 스케줄러 등).
   * spanId 를 생략하면 이 작업을 위한 새 spanId 를 발급한다.
   */
  run<T>(traceId: string, fn: () => T, spanId: string = generateSpanId()): T {
    return storage.run({ traceId, spanId }, fn);
  },

  /** 새 traceId 로 fn 실행 (요청과 무관한 배치/스케줄러 작업에서 사용) */
  runWithNewTrace<T>(fn: () => T): T {
    return storage.run(
      {
        traceId: getOtelTraceId() ?? generateTraceId(),
        spanId: getOtelSpanId() ?? generateSpanId(),
      },
      fn,
    );
  },

  /** 현재 컨텍스트의 traceId. 요청과 무관한 로그(기동 등)에서는 undefined */
  getTraceId(): string | undefined {
    return storage.getStore()?.traceId ?? getOtelTraceId();
  },

  /**
   * 현재 작업의 spanId. 요청과 무관한 로그에서는 undefined.
   * OTel 이 활성화되어 있으면 현재 활성 Span(하위 Span 포함)의 spanId, 아니면 요청 단위 spanId.
   */
  getSpanId(): string | undefined {
    return getOtelSpanId() ?? storage.getStore()?.spanId;
  },
};

/**
 * 수신 요청 헤더로부터 traceId 결정.
 * 1) W3C traceparent  2) OpenTelemetry 활성 Span  3) 신규 생성
 *
 * x-trace-id 수신 헤더는 사용하지 않는다.
 * - trace_id 를 항상 W3C 형식(32자리 hex)으로 유지해 OTel(Tempo) trace ID 와 어긋나지 않게 하고
 * - 외부 입력 문자열이 trace_id 로 기록되는 경로를 없앤다.
 */
export function resolveIncomingTraceId(
  headers: Record<string, string | string[] | undefined>,
): string {
  const first = (v: string | string[] | undefined) =>
    Array.isArray(v) ? v[0] : v;
  return (
    parseTraceparent(first(headers[TRACEPARENT_HEADER])) ??
    getOtelTraceId() ??
    generateTraceId()
  );
}

/**
 * 다른 서비스 호출 시 붙일 헤더. W3C traceparent 하나만 반환한다.
 *   traceparent: 00-{traceId}-{parent-id = 현재 작업의 spanId}-{flags}
 *
 * - OTel 활성: 현재 활성 Span 의 traceId / spanId / sampled 플래그를 그대로 사용
 *   (HttpService·axios 호출은 OTel HTTP instrumentation 이 하위 Span 으로 다시 덮어쓴다.
 *    fetch(undici) 는 계측되지 않으므로 이 값이 그대로 전달된다)
 * - OTel 비활성: 요청 컨텍스트의 traceId / spanId 사용
 * - 요청 컨텍스트 밖이거나 traceId 가 W3C 형식(32자리 hex)이 아니면 빈 객체
 */
export function buildOutgoingTraceHeaders(): Record<string, string> {
  const otel = getOtelSpanContext();
  if (otel) {
    const flags = otel.traceFlags.toString(16).padStart(2, '0');
    return {
      [TRACEPARENT_HEADER]: `00-${otel.traceId}-${otel.spanId}-${flags}`,
    };
  }

  const traceId = TraceContext.getTraceId();
  if (!traceId || !/^[0-9a-f]{32}$/.test(traceId)) return {};
  const parentId = TraceContext.getSpanId() ?? generateSpanId();
  return { [TRACEPARENT_HEADER]: `00-${traceId}-${parentId}-01` };
}
