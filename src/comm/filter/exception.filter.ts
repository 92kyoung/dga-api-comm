import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { trace } from '@opentelemetry/api';
import type { Request } from 'express';
import { ApiErrorResponseDto } from '../dto/api-response.dto';
import { AppLogger, buildHttpLogInfo, emitHttpLog } from '../logger/logger';

const CONTEXT = 'ExceptionFilter';
const DEFAULT_CODE = 'INTERNAL_SERVER_ERROR';

/** body-parser 가 던지는 에러 (잘못된 JSON 등) */
interface HttpErrorLike {
  statusCode: number;
  message: string;
}

const isHttpErrorLike = (e: unknown): e is HttpErrorLike =>
  !!e &&
  typeof e === 'object' &&
  typeof (e as HttpErrorLike).statusCode === 'number' &&
  typeof (e as HttpErrorLike).message === 'string';

interface ResolvedException {
  status: number;
  reason?: unknown;
  code: string;
  message: string;
  details?: unknown;
}

/** 예외 → 상태 코드 + 응답 내용 */
function resolveException(exception: unknown): ResolvedException {
  if (exception instanceof HttpException) {
    const status = exception.getStatus();
    const res = exception.getResponse();

    if (typeof res === 'string') {
      return { status, reason: res, code: DEFAULT_CODE, message: res };
    }

    const body = res as {
      message?: unknown;
      error?: unknown;
      errorCode?: unknown;
    };
    const reason = 'message' in body ? body.message : exception.message;

    // ValidationPipe: message 가 배열
    if (Array.isArray(body.message)) {
      return {
        status,
        reason,
        code: 'VALIDATION_ERROR',
        message: 'Validation failed',
        details: body.message,
      };
    }
    return {
      status,
      reason,
      code:
        (typeof body.error === 'string' && body.error) ||
        (typeof body.errorCode === 'string' && body.errorCode) ||
        DEFAULT_CODE,
      message:
        (typeof body.message === 'string' && body.message) || exception.message,
    };
  }

  if (isHttpErrorLike(exception)) {
    return {
      status: exception.statusCode,
      reason: exception.message,
      code: 'BAD_REQUEST',
      message: exception.message,
    };
  }

  // 그 외 예외
  return {
    status: HttpStatus.INTERNAL_SERVER_ERROR,
    code: DEFAULT_CODE,
    message:
      exception instanceof Error && exception.message
        ? exception.message
        : 'An unexpected internal server error occurred',
  };
}

/** 전역 예외 필터: ERROR 로그 + ApiErrorResponseDto 응답 */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new AppLogger(CONTEXT);

  constructor(private readonly httpAdapterHost: HttpAdapterHost) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    if (host.getType() !== 'http') {
      // RPC / WebSocket 은 기본 처리에 맡긴다
      this.logger.error('Unhandled exception', exception, {
        contextType: host.getType(),
      });
      throw exception;
    }

    const resolved = resolveException(exception);
    this.logException(exception, host, resolved);

    const { httpAdapter } = this.httpAdapterHost;
    const response: unknown = host.switchToHttp().getResponse();
    if (httpAdapter.isHeadersSent(response)) return;

    // 미들웨어 전에 실패한 요청(잘못된 JSON 등)에도 x-trace-id 를 붙인다
    const traceId = trace.getActiveSpan()?.spanContext().traceId;
    if (traceId) httpAdapter.setHeader(response, 'x-trace-id', traceId);
    httpAdapter.reply(
      response,
      ApiErrorResponseDto.fail(
        resolved.code,
        resolved.message,
        resolved.details,
      ),
      resolved.status,
    );
  }

  private logException(
    exception: unknown,
    host: ArgumentsHost,
    { status, reason }: ResolvedException,
  ): void {
    const req = host.switchToHttp().getRequest<Request>();
    const http = buildHttpLogInfo(req, status);
    if (status < 500) {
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
