import {
  type ArgumentsHost,
  Catch,
  type HttpServer,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import { BaseExceptionFilter } from '@nestjs/core';
import type { Request } from 'express';
import { AppLogger, emitHttpLog } from '../app-logger';
import { buildHttpLogInfo } from './http-log.util';

const CONTEXT = 'ExceptionFilter';

/** Express body-parser 등 "http-errors" 라이브러리가 던지는 에러 (잘못된 JSON → 400, 용량 초과 → 413 등) */
interface HttpErrorLike {
  statusCode: number;
  message: string;
}

const isHttpErrorLike = (e: unknown): e is HttpErrorLike =>
  !!e &&
  typeof e === 'object' &&
  typeof (e as HttpErrorLike).statusCode === 'number' &&
  typeof (e as HttpErrorLike).message === 'string';

/**
 * HTTP 4xx/5xx 및 예외를 ERROR 로 기록한다. **응답은 변경하지 않는다.**
 *
 * - 로그
 *   - 4xx: 예외 사유만 기록 (stack 생략)        → 'HTTP request failed'
 *   - 5xx / 처리되지 않은 예외: stack 포함        → 'Unhandled exception'
 *   - 요청 정보는 `http`, 예외 사유는 `data` 에 기록
 * - 응답
 *   - Nest 기본 예외 처리(BaseExceptionFilter)에 그대로 위임한다. 로그 모듈이 API 응답 형식을 바꾸지 않기 위함.
 *     (5xx 의 내부 메시지는 Nest 기본 동작대로 'Internal server error' 로 숨겨진다)
 *   - 클라이언트는 응답 헤더 x-trace-id 로 traceId 를 확인한다.
 */
@Catch()
export class AllExceptionsFilter extends BaseExceptionFilter {
  private readonly logger = new AppLogger(CONTEXT);

  override catch(exception: unknown, host: ArgumentsHost): void {
    if (host.getType() !== 'http') {
      // RPC / WebSocket 등은 각 트랜스포트의 기본 처리에 맡긴다
      this.logger.error('Unhandled exception', exception, {
        contextType: host.getType(),
      });
      throw exception;
    }

    this.logException(exception, host);
    super.catch(exception, host);
  }

  /**
   * Nest 기본 구현은 HttpException 이 아닌 예외를 응답한 뒤 'ExceptionsHandler' 로 한 번 더
   * ERROR 로그를 남긴다. 이미 logException 에서 기록했으므로 응답 부분만 동일하게 수행한다.
   */
  override handleUnknownError(
    exception: unknown,
    host: ArgumentsHost,
    applicationRef: HttpServer,
  ): void {
    const body = this.isHttpError(exception)
      ? {
          statusCode: exception.statusCode,
          message: this.getHttpErrorMessage(exception),
        }
      : {
          statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
          message: 'Internal server error',
        };
    const response: unknown = host.getArgByIndex(1);
    if (!applicationRef.isHeadersSent(response)) {
      applicationRef.reply(response, body, body.statusCode);
    } else {
      applicationRef.end(response);
    }
  }

  private logException(exception: unknown, host: ArgumentsHost): void {
    const req = host.switchToHttp().getRequest<Request>();

    let statusCode: number = HttpStatus.INTERNAL_SERVER_ERROR;
    let reason: unknown;
    if (exception instanceof HttpException) {
      statusCode = exception.getStatus();
      const body = exception.getResponse();
      reason =
        typeof body === 'object' && body !== null && 'message' in body
          ? (body as { message: unknown }).message
          : exception.message;
    } else if (isHttpErrorLike(exception)) {
      statusCode = exception.statusCode;
      reason = exception.message;
    }

    const http = buildHttpLogInfo(req, statusCode);
    if (statusCode < 500) {
      const errorName =
        exception instanceof Error ? exception.name : typeof exception;
      emitHttpLog('error', CONTEXT, 'HTTP request failed', http, {
        data: { errorName, reason },
      });
    } else {
      emitHttpLog('error', CONTEXT, 'Unhandled exception', http, {
        error: exception,
      });
    }
  }
}
