import { AsyncLocalStorage } from 'node:async_hooks';
import { Injectable, type NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { emitHttpLog } from '../app-logger';
import { buildHttpLogInfo, markRequestStart } from './http-log.util';

const CONTEXT = 'HttpLogger';

/**
 * 요청 처리 결과 요약 로그. 요청 정보는 `http` 필드에 기록한다.
 *   http: { remote_ip, method, path, query?, status_code, duration_ms }
 * - 요청/응답 Body 는 기록하지 않는다. 필요한 업무 필드만 각 서비스에서 `data` 로 기록한다.
 * - query 는 공통 마스킹 정책을 거쳐 기록된다.
 */
@Injectable()
export class HttpLoggerMiddleware implements NestMiddleware {
  use(req: Request, res: Response, next: NextFunction): void {
    markRequestStart(req);

    // finish 이벤트는 다른 비동기 컨텍스트에서 실행되므로 현재(trace) 컨텍스트를 바인딩한다.
    res.on(
      'finish',
      AsyncLocalStorage.bind(() => {
        emitHttpLog(
          'info',
          CONTEXT,
          'HTTP request completed',
          buildHttpLogInfo(req, res.statusCode),
        );
      }),
    );
    next();
  }
}
