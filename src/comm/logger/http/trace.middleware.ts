import { Injectable, type NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import {
  resolveIncomingTraceId,
  TRACE_ID_HEADER,
  TraceContext,
} from '../trace/trace-context';

/**
 * 최초 요청 시 TraceId 를 생성하고, 상위 서비스가 traceparent 로 보냈으면 그 값을 유지한다.
 * (요청 헤더 x-trace-id 는 사용하지 않으며, 결정된 traceId 를 응답 헤더 x-trace-id 로 돌려준다)
 * 요청마다 새 spanId 를 발급하며, 이후 같은 요청에서 남기는 모든 로그에 trace_id / span_id 가 자동으로 포함된다.
 */
@Injectable()
export class TraceMiddleware implements NestMiddleware {
  use(req: Request, res: Response, next: NextFunction): void {
    const traceId = resolveIncomingTraceId(req.headers);
    res.setHeader(TRACE_ID_HEADER, traceId);
    TraceContext.run(traceId, () => next());
  }
}
