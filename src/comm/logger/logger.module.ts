/** AppModule 에 import 하면 HttpMiddleware 와 AllExceptionsFilter 가 적용된다 */
import { HttpModule } from '@nestjs/axios';
import {
  Global,
  Injectable,
  type MiddlewareConsumer,
  Module,
  type NestMiddleware,
  type NestModule,
  RequestMethod,
} from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { context, trace } from '@opentelemetry/api';
import type { NextFunction, Request, Response } from 'express';
import { AllExceptionsFilter } from '../filter/exception.filter';
import { buildHttpLogInfo, emitHttpLog, markRequestStart } from './logger';

/** 모든 요청: 응답 헤더 x-trace-id + 요청 완료 로그 */
@Injectable()
export class HttpMiddleware implements NestMiddleware {
  use(req: Request, res: Response, next: NextFunction): void {
    markRequestStart(req);

    const traceId = trace.getActiveSpan()?.spanContext().traceId;
    if (traceId) res.setHeader('x-trace-id', traceId);

    // finish 시점에도 trace_id 가 찍히도록 현재 Span 을 묶어 둔다
    res.on(
      'finish',
      context.bind(context.active(), () => {
        emitHttpLog(
          'info',
          'HttpLogger',
          'HTTP request completed',
          buildHttpLogInfo(req, res.statusCode),
        );
      }),
    );
    next();
  }
}

@Global()
@Module({
  imports: [HttpModule.register({ timeout: 10_000 })],
  providers: [{ provide: APP_FILTER, useClass: AllExceptionsFilter }],
  exports: [HttpModule],
})
export class LoggerModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer
      .apply(HttpMiddleware)
      .forRoutes({ path: '{*splat}', method: RequestMethod.ALL });
  }
}
