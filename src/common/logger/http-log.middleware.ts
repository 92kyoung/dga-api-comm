/**
 * 요청 로그
 * - HttpLogMiddleware: 모든 요청에 x-trace-id 응답 헤더 + 요청 완료 로그 한 줄
 * - http 필드(IP, method, path, query, 상태 코드, 처리 시간) 생성 (예외 필터도 사용)
 */
import { Injectable, type NestMiddleware } from '@nestjs/common';
import { context, trace } from '@opentelemetry/api';
import type { NextFunction, Request, Response } from 'express';
import { getLogPolicy, isLogExcludedPath } from './log-policy';
import { emitHttpLog, type HttpLogInfo } from './logger';

// ===========================================================================
// 1. http 필드
// ===========================================================================

const startTimes = new WeakMap<Request, bigint>();

/**
 * 요청 시작 시각 기록 (duration_ms 계산용).
 */
export function markRequestStart(req: Request): boolean {
  if (startTimes.has(req)) return false;
  startTimes.set(req, process.hrtime.bigint());
  return true;
}

const errorLogged = new WeakSet<Request>();

/** 예외 필터가 이 요청의 에러 로그를 남겼음을 표시 (요청 완료 로그를 생략하게) */
export function markErrorLogged(req: Request): void {
  errorLogged.add(req);
}

/** 예외 필터가 이 요청의 에러 로그를 이미 남겼는지 */
export function isErrorLogged(req: Request): boolean {
  return errorLogged.has(req);
}

function remoteIp(req: Request): string {
  const ip = req.ip ?? req.socket?.remoteAddress ?? '';
  return ip.startsWith('::ffff:') ? ip.slice(7) : ip;
}

/** 요청 정보로 `http` 필드를 만든다. 정책(http.fields)에 있는 필드만 남긴다 */
export function buildHttpLogInfo(
  req: Request,
  statusCode: number,
): HttpLogInfo {
  const fields = getLogPolicy().http.fields;
  const query = req.query as Record<string, unknown> | undefined;
  const start = startTimes.get(req);
  const info: HttpLogInfo = {
    remote_ip: remoteIp(req),
    method: req.method,
    path: req.originalUrl.split('?')[0],
    ...(query && Object.keys(query).length > 0 ? { query: { ...query } } : {}),
    status_code: statusCode,
    duration_ms:
      start === undefined
        ? 0
        : Math.round(Number(process.hrtime.bigint() - start) / 1e6),
  };
  for (const key of Object.keys(info) as (keyof HttpLogInfo)[]) {
    if (!fields.includes(key)) delete info[key];
  }
  return info;
}

// ===========================================================================
// 2. 미들웨어
// ===========================================================================

/** 모든 요청: 응답 헤더 x-trace-id + 요청 완료 로그 */
@Injectable()
export class HttpLogMiddleware implements NestMiddleware {
  use(req: Request, res: Response, next: NextFunction): void {
    if (!markRequestStart(req)) return next();

    const traceId = trace.getActiveSpan()?.spanContext().traceId;
    if (traceId) res.setHeader('x-trace-id', traceId);

    // 정책의 excludePaths 는 정상 응답 로그를 남기지 않는다
    const excluded = isLogExcludedPath(req.originalUrl);

    // finish 시점에도 trace_id 가 찍히도록 현재 Span 을 묶어 둔다
    res.on(
      'finish',
      context.bind(context.active(), () => {
        if (excluded && res.statusCode < 400) return;
        if (isErrorLogged(req)) return;
        emitHttpLog(
          res.statusCode >= 400 ? 'error' : 'info',
          'HttpLogger',
          'HTTP request completed',
          buildHttpLogInfo(req, res.statusCode),
        );
      }),
    );
    next();
  }
}
