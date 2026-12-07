import type { Request } from 'express';
import { getLoggerConfig } from '../app-logger';
import type { HttpLogField } from '../logger.config';

/**
 * 로그 Schema 의 `http` 필드. 모든 하위 필드는 선택이다.
 * 서비스별로 LOG_HTTP_EXCLUDE 에 지정한 필드는 기록하지 않는다. (미설정·빈 값이면 전부 기록)
 */
export interface HttpLogInfo {
  /** 요청을 보낸 클라이언트 IP (프록시 뒤라면 app.set('trust proxy', ...) 설정 필요) */
  remote_ip?: string;
  method?: string;
  /** 요청 URI 경로 (쿼리스트링 제외) */
  path?: string;
  /** Query Parameter. 없으면 생략 */
  query?: Record<string, unknown>;
  status_code?: number;
  /** 요청 수신부터 로그 시점까지의 처리 시간 (ms, 정수) */
  duration_ms?: number;
}

const startTimes = new WeakMap<Request, bigint>();

/** 요청 처리 시작 시각 기록 (HttpLoggerMiddleware 에서 호출) */
export function markRequestStart(req: Request): void {
  if (!startTimes.has(req)) startTimes.set(req, process.hrtime.bigint());
}

function remoteIp(req: Request): string {
  const ip = req.ip ?? req.socket?.remoteAddress ?? '';
  // IPv4-mapped IPv6 (::ffff:192.168.0.10) → 192.168.0.10
  return ip.startsWith('::ffff:') ? ip.slice(7) : ip;
}

/**
 * 요청 정보로 `http` 필드를 만든다. 필드 순서는 Schema 표 순서를 따른다.
 *
 * @param exclude 기록하지 않을 하위 필드. 생략하면 로거 설정(LOG_HTTP_EXCLUDE)을 따른다.
 */
export function buildHttpLogInfo(
  req: Request,
  statusCode: number,
  exclude: readonly HttpLogField[] = getLoggerConfig().httpExclude ?? [],
): HttpLogInfo {
  const skip = new Set(exclude);
  const http: HttpLogInfo = {};

  if (!skip.has('remote_ip')) http.remote_ip = remoteIp(req);
  if (!skip.has('method')) http.method = req.method;
  if (!skip.has('path')) http.path = req.originalUrl.split('?')[0];
  if (!skip.has('query')) {
    const query = req.query as Record<string, unknown> | undefined;
    if (query && typeof query === 'object' && Object.keys(query).length > 0) {
      http.query = { ...query };
    }
  }
  if (!skip.has('status_code')) http.status_code = statusCode;
  if (!skip.has('duration_ms')) {
    const start = startTimes.get(req);
    http.duration_ms =
      start === undefined
        ? 0
        : Math.round(Number(process.hrtime.bigint() - start) / 1e6);
  }
  return http;
}
