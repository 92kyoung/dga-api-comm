import { format, type Logform } from 'winston';
import { maskData, maskText } from '../masking/mask.util';

// triple-beam 의 LEVEL/SPLAT 과 동일한 Symbol (winston 내부 레벨 필터링 키)
const LEVEL = Symbol.for('level');
const SPLAT = Symbol.for('splat');

/** 공통 Schema 의 필드 (출력 순서 그대로) */
export interface StandardLogRecord {
  timestamp: string;
  level: 'error' | 'warn' | 'info' | 'debug';
  context: string;
  message: string;
  trace_id?: string;
  span_id?: string;
  stack?: string;
  data?: Record<string, unknown>;
  http?: Record<string, unknown>;
}

const SCHEMA_KEYS = new Set([
  'timestamp',
  'level',
  'context',
  'message',
  'trace_id',
  'span_id',
  'stack',
  'data',
  'http',
]);

const DEFAULT_CONTEXT = 'Application';

function normalizeLevel(level: string): StandardLogRecord['level'] {
  switch (level) {
    case 'error':
    case 'fatal':
      return 'error';
    case 'warn':
      return 'warn';
    case 'info':
    case 'http':
      return 'info';
    default:
      return 'debug'; // verbose, debug, silly
  }
}

function normalizeStack(stack: unknown): string | undefined {
  // nest-winston 은 stack 을 [trace] 배열로 넘긴다.
  const values = (Array.isArray(stack) ? stack : [stack]).filter(
    (s): s is string => typeof s === 'string' && s.length > 0,
  );
  return values.length ? values.join('\n') : undefined;
}

function normalizeMessage(message: unknown): string {
  if (typeof message === 'string') return message;
  if (message instanceof Error) return message.message;
  if (message === undefined || message === null) return '';
  try {
    return JSON.stringify(message);
  } catch {
    return String(message);
  }
}

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * 모든 로그를 공통 Schema 로 정규화하고 마스킹을 적용한다.
 * Logger 레벨 format 으로 등록하므로 Console / Application / Error 모든 출력 경로에 동일하게 적용된다.
 *
 * - Schema 외의 필드(서드파티 라이브러리가 넘긴 meta 등)는 `data` 하위로 이동
 * - message / stack : 문자열 패턴 기반 마스킹
 * - data / http     : 필드명 기반 마스킹 (중첩 객체/배열 포함)
 */
export const standardFormat = format((info: Logform.TransformableInfo) => {
  const src = info as Logform.TransformableInfo & Record<string, unknown>;

  let data: Record<string, unknown> | undefined;
  if (src.data !== undefined) {
    data =
      src.data && typeof src.data === 'object' && !Array.isArray(src.data)
        ? { ...(src.data as Record<string, unknown>) }
        : { value: src.data };
  }
  for (const key of Object.keys(src)) {
    if (!SCHEMA_KEYS.has(key) && src[key] !== undefined) {
      (data ??= {})[key] = src[key];
    }
  }

  // http 는 객체만 허용. 그 외 형태는 data 로 이동
  if (src.http !== undefined && !isPlainObject(src.http)) {
    (data ??= {}).http = src.http;
  }

  const record: Record<string | symbol, unknown> = {
    timestamp:
      typeof src.timestamp === 'string'
        ? src.timestamp
        : new Date().toISOString(),
    level: normalizeLevel(String(src.level)),
    context:
      typeof src.context === 'string' && src.context
        ? src.context
        : DEFAULT_CONTEXT,
    message: maskText(normalizeMessage(src.message)),
  };

  if (typeof src.trace_id === 'string' && src.trace_id) {
    record.trace_id = src.trace_id;
  }
  if (typeof src.span_id === 'string' && src.span_id) {
    record.span_id = src.span_id;
  }
  const stack = normalizeStack(src.stack);
  if (stack) record.stack = maskText(stack);
  if (data && Object.keys(data).length > 0) {
    record.data = maskData(data);
  }
  if (isPlainObject(src.http) && Object.keys(src.http).length > 0) {
    // query 등에 민감 필드가 섞일 수 있으므로 동일 정책으로 마스킹
    record.http = maskData(src.http);
  }

  // Transport 의 레벨 필터링에 사용되는 Symbol 유지
  record[LEVEL] = src[LEVEL];
  if (src[SPLAT]) record[SPLAT] = src[SPLAT];
  return record as Logform.TransformableInfo;
});

/** 파일 로그: JSON Lines (Schema 필드 순서 유지) */
export const jsonLineFormat = (): Logform.Format =>
  format.json({ deterministic: false } as Parameters<typeof format.json>[0]);
