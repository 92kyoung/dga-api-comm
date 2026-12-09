/** AppModule 에 import 하면 HttpMiddleware, HttpExceptionFilter, app_configs 로그 설정(LOG_LEVEL, LOG_DIR)이 적용된다 */
import { HttpModule } from '@nestjs/axios';
import {
  Global,
  Injectable,
  type MiddlewareConsumer,
  Module,
  type NestMiddleware,
  type NestModule,
  type OnModuleInit,
  RequestMethod,
} from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { context, trace } from '@opentelemetry/api';
import type { NextFunction, Request, Response } from 'express';
import { AppConfigService } from '../app-config/app-config.service';
import { isHealthCheckPath } from './utils/is-health-check';
import {
  AppLogger,
  buildHttpLogInfo,
  emitHttpLog,
  getLoggerConfig,
  isErrorLogged,
  markRequestStart,
  setLogDir,
  setLogLevel,
  toLogLevel,
} from './logger';
import { HttpExceptionFilter } from '../filters/http-exception.filter';

/**
 * 모든 요청: 응답 헤더 x-trace-id + 요청 완료 로그
 */
@Injectable()
export class HttpMiddleware implements NestMiddleware {
  use(req: Request, res: Response, next: NextFunction): void {
    if (!markRequestStart(req)) return next();

    const traceId = trace.getActiveSpan()?.spanContext().traceId;
    if (traceId) res.setHeader('x-trace-id', traceId);

    const healthCheck = isHealthCheckPath(req.originalUrl);

    // finish 시점에도 trace_id 가 찍히도록 현재 Span 을 묶어 둔다
    res.on(
      'finish',
      context.bind(context.active(), () => {
        if (healthCheck && res.statusCode < 400) return;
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

/**
 * 로그 설정은 app_configs 를 따른다 (환경변수는 읽지 않음)
 * - 기동 시: LOG_DIR, LOG_LEVEL 적용. 그 전에 남긴 로그는 기본값(logs/, info)으로 기록된다.
 * - 재로딩 시: LOG_LEVEL 만 즉시 반영. LOG_DIR 은 재기동해야 반영된다.
 */
@Global()
@Module({
  imports: [HttpModule.register({ timeout: 10_000 })],
  providers: [{ provide: APP_FILTER, useClass: HttpExceptionFilter }],
  exports: [HttpModule],
})
export class LoggerModule implements NestModule, OnModuleInit {
  private readonly logger = new AppLogger(LoggerModule.name);

  constructor(private readonly appConfig: AppConfigService) {}

  onModuleInit(): void {
    const dir = this.appConfig.get<string>('LOG_DIR');
    if (dir && setLogDir(dir)) {
      this.logger.info('Log directory changed', { dir: getLoggerConfig().dir });
    }

    this.applyLogLevel();
    this.appConfig.onChange((changedKeys) => {
      if (changedKeys.includes('LOG_LEVEL')) this.applyLogLevel();
    });
  }

  private applyLogLevel(): void {
    const previous = getLoggerConfig().level;
    const next = toLogLevel(this.appConfig.get<string>('LOG_LEVEL'));
    if (setLogLevel(next)) {
      this.logger.info('Log level changed', { previous, next });
    }
  }

  configure(consumer: MiddlewareConsumer): void {
    consumer
      .apply(HttpMiddleware)
      .forRoutes({ path: '{*splat}', method: RequestMethod.ALL });
  }
}
