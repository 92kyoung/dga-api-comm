import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import { trace } from '@opentelemetry/api';
import { STATUS_CODES } from 'node:http';
import type { Request, Response } from 'express';
import { ApiErrorResponseDto } from '../dto/api-response.dto';
import { buildHttpLogInfo, markErrorLogged } from '../logger/http-log.middleware';
import { emitHttpLog } from '../logger/logger';

const CONTEXT = 'ExceptionFilter';

/** 전역 예외 필터: ERROR 로그 + ApiErrorResponseDto 응답 */
@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();

    let status: number = HttpStatus.INTERNAL_SERVER_ERROR;
    let errorCode = 'INTERNAL_SERVER_ERROR';
    let errorMessage = 'An unexpected internal server error occurred';
    let errorDetails: unknown = null;

    if (exception instanceof HttpException) {
      status = exception.getStatus();
      const res = exception.getResponse() as
        string | { message?: unknown; error?: string; errorCode?: string };

      if (typeof res === 'string') {
        errorMessage = res;
      } else if (Array.isArray(res.message)) {
        errorCode = 'VALIDATION_ERROR';
        errorMessage = 'Validation failed';
        errorDetails = res.message;
      } else {
        // new XxxException(msg, { cause }) 는 res.error(기본 설명 'Bad Gateway' 등)가 비어 있어
        // 상태 코드의 표준 문구로 채운다 (Nest 기본 설명과 같은 값)
        errorCode =
          res.error || res.errorCode || STATUS_CODES[status] || errorCode;
        errorMessage =
          (typeof res.message === 'string' && res.message) || exception.message;
      }
    } else if (exception instanceof Error && exception.message) {
      errorMessage = exception.message;
    }

    // error 필드: 4xx 는 stack 없이, 5xx 는 stack·cause 포함
    // HttpException 이면 응답과 같은 code/message 를 쓰고, 그 외 예외는 원래 code(ETIMEDOUT 등)를 둔다
    const isServerError = status >= 500;
    const isHttpException = exception instanceof HttpException;
    emitHttpLog(
      'error',
      CONTEXT,
      isServerError ? 'Unhandled exception' : 'HTTP request failed',
      buildHttpLogInfo(request, status),
      {
        error: exception,
        omitStack: !isServerError,
        errorCode: isHttpException ? errorCode : undefined,
        errorMessage: isHttpException ? errorMessage : undefined,
        data: Array.isArray(errorDetails)
          ? { validation_errors: errorDetails }
          : undefined,
      },
    );
    // 요청당 로그 한 줄: HttpLogger 미들웨어가 완료 로그를 다시 남기지 않게 표시
    markErrorLogged(request);

    if (response.headersSent) return;

    // 미들웨어 전에 실패한 요청(잘못된 JSON 등)에도 x-trace-id 를 붙인다
    const traceId = trace.getActiveSpan()?.spanContext().traceId;
    if (traceId) response.setHeader('x-trace-id', traceId);

    response
      .status(status)
      .json(ApiErrorResponseDto.fail(errorCode, errorMessage, errorDetails));
  }
}
