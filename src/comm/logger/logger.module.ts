import { HttpModule } from '@nestjs/axios';
import {
  Global,
  type MiddlewareConsumer,
  Module,
  type NestModule,
  RequestMethod,
} from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { AllExceptionsFilter } from './http/all-exceptions.filter';
import { HttpLoggerMiddleware } from './http/http-logger.middleware';
import { TraceMiddleware } from './http/trace.middleware';
import { TracePropagationService } from './http/trace-propagation.service';

/**
 * 공통 로그 모듈. AppModule 에 import 하면
 * - 모든 요청에 TraceId 부여 / 응답 헤더 x-trace-id
 * - 요청 처리 요약 로그
 * - 예외 ERROR 로그
 * - HttpService 호출 시 TraceId 헤더 전파
 * 가 적용된다.
 */
@Global()
@Module({
  imports: [HttpModule.register({ timeout: 10_000 })],
  providers: [
    TracePropagationService,
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
  ],
  exports: [HttpModule],
})
export class LoggerModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer
      .apply(TraceMiddleware, HttpLoggerMiddleware)
      .forRoutes({ path: '{*splat}', method: RequestMethod.ALL });
  }
}
