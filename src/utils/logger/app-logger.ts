import type { LoggerService } from '@nestjs/common';
import type * as winston from 'winston';
import {
  loadLoggerConfig,
  type LoggerConfig,
  type LogLevel,
} from './logger.config';
import type { HttpLogInfo } from './http/http-log.util';
import { TraceContext } from './trace/trace-context';
import { createWinstonLogger } from './winston.config';

export type LogData = Record<string, unknown>;

// ---------------------------------------------------------------------------
// Root logger (프로세스당 1개)
// ---------------------------------------------------------------------------

let rootLogger: winston.Logger | undefined;
let loggerConfig: LoggerConfig | undefined;

/** main.ts 에서 NestFactory.create 이전에 1회 호출 */
export function initLogger(
  config: LoggerConfig = loadLoggerConfig(),
): winston.Logger {
  rootLogger?.close();
  loggerConfig = config;
  rootLogger = createWinstonLogger(config);
  if (config.httpExcludeUnknown?.length) {
    rootLogger.warn('Unknown LOG_HTTP_EXCLUDE fields ignored', {
      context: 'LoggerConfig',
      data: { unknown: config.httpExcludeUnknown },
    });
  }
  return rootLogger;
}

export function getRootLogger(): winston.Logger {
  return rootLogger ?? initLogger();
}

export function getLoggerConfig(): LoggerConfig {
  if (!loggerConfig) initLogger();
  return loggerConfig as LoggerConfig;
}

/** 종료 시 파일 버퍼 flush */
export function closeLogger(): Promise<void> {
  const logger = rootLogger;
  if (!logger) return Promise.resolve();
  rootLogger = undefined;
  return new Promise((resolve) => {
    logger.on('finish', () => resolve());
    logger.end();
  });
}

interface LogEntry {
  level: LogLevel;
  context: string;
  message: string;
  data?: LogData;
  error?: unknown;
  stack?: string;
  http?: HttpLogInfo;
}

function isErrorLike(value: unknown): value is Error {
  return (
    value instanceof Error ||
    (!!value &&
      typeof value === 'object' &&
      typeof (value as Error).message === 'string' &&
      typeof (value as Error).stack === 'string')
  );
}

function emit(entry: LogEntry): void {
  const logger = getRootLogger();
  if (!logger.isLevelEnabled(entry.level)) return;

  const info: Record<string, unknown> = {
    level: entry.level,
    message: entry.message,
    context: entry.context,
  };

  // trace_id / span_id 는 호출 시점(요청 컨텍스트 내부)에서 확정한다.
  const traceId = TraceContext.getTraceId();
  if (traceId) info.trace_id = traceId;
  const spanId = TraceContext.getSpanId();
  if (spanId) info.span_id = spanId;

  let data = entry.data;
  if (entry.error !== undefined) {
    if (isErrorLike(entry.error)) {
      info.stack = entry.stack ?? entry.error.stack;
      data = { ...data, error: entry.error };
    } else {
      data = { ...data, error: entry.error };
    }
  } else if (entry.stack) {
    info.stack = entry.stack;
  }
  if (data && Object.keys(data).length > 0) info.data = data;
  if (entry.http && Object.keys(entry.http).length > 0) info.http = entry.http;

  logger.log(info as winston.LogEntry);
}

/**
 * `http` 필드를 포함한 로그. 공통 HTTP 미들웨어/예외 필터 전용 (index.ts 로 공개하지 않음)
 */
export function emitHttpLog(
  level: LogLevel,
  context: string,
  message: string,
  http: HttpLogInfo,
  options: { data?: LogData; error?: unknown } = {},
): void {
  emit({ level, context, message, http, ...options });
}

// ---------------------------------------------------------------------------
// AppLogger: 서비스 코드에서 사용하는 로거
// ---------------------------------------------------------------------------

/**
 * 공통 Schema 로 로그를 남기는 로거.
 *
 *   private readonly logger = new AppLogger(TransactionService.name);
 *
 *   this.logger.info('Transaction submitted', { chainId, txHash, signerType });
 *   this.logger.error('Transaction submit failed', err, { chainId });
 *
 * - message 에는 고정된 영어 문장만 사용한다. (변수, 업무 정보 금지)
 * - 업무 정보는 필요한 필드만 골라 data 로 넘긴다. (요청/응답 Body, Config 전체 금지)
 * - trace_id / span_id 는 현재 요청 컨텍스트에서 자동으로 채워진다.
 */
export class AppLogger {
  constructor(private context: string = 'Application') {}

  setContext(context: string): void {
    this.context = context;
  }

  debug(message: string, data?: LogData): void {
    emit({ level: 'debug', context: this.context, message, data });
  }

  info(message: string, data?: LogData): void {
    emit({ level: 'info', context: this.context, message, data });
  }

  /** info 의 별칭 (Nest Logger 와 호환) */
  log(message: string, data?: LogData): void {
    this.info(message, data);
  }

  warn(message: string, data?: LogData): void {
    emit({ level: 'warn', context: this.context, message, data });
  }

  /**
   * @param error 발생한 예외 (stack 은 최상위 `stack` 필드, name/message 는 data.error 로 기록)
   *              Error 가 아닌 객체만 넘기면 data 로 취급한다.
   */
  error(message: string, error?: unknown, data?: LogData): void {
    if (
      data === undefined &&
      error !== null &&
      typeof error === 'object' &&
      !isErrorLike(error)
    ) {
      emit({
        level: 'error',
        context: this.context,
        message,
        data: error as LogData,
      });
      return;
    }
    emit({ level: 'error', context: this.context, message, data, error });
  }
}

// ---------------------------------------------------------------------------
// NestLoggerAdapter: Nest 프레임워크 내부 로그(@nestjs/common Logger 포함)를 공통 Schema 로 변환
// ---------------------------------------------------------------------------

const looksLikeStack = (v: unknown): v is string =>
  typeof v === 'string' && /\n\s+at\s/.test(v);

/**
 * app.useLogger / NestFactory.create({ logger }) 에 등록.
 * Nest Logger 호출 규칙: log(message, ...optionalParams, context) / error(message, stack?, context?)
 */
export class NestLoggerAdapter implements LoggerService {
  log(message: unknown, ...params: unknown[]): void {
    this.write('info', message, params);
  }
  error(message: unknown, ...params: unknown[]): void {
    this.write('error', message, params);
  }
  warn(message: unknown, ...params: unknown[]): void {
    this.write('warn', message, params);
  }
  debug(message: unknown, ...params: unknown[]): void {
    this.write('debug', message, params);
  }
  verbose(message: unknown, ...params: unknown[]): void {
    this.write('debug', message, params);
  }
  fatal(message: unknown, ...params: unknown[]): void {
    this.write('error', message, params);
  }

  private write(level: LogLevel, message: unknown, params: unknown[]): void {
    const args = [...params];
    let context = 'Nest';
    const last = args.at(-1);
    if (typeof last === 'string' && !looksLikeStack(last)) {
      context = args.pop() as string;
    }

    let stack: string | undefined;
    if (level === 'error' && looksLikeStack(args.at(-1))) {
      stack = args.pop() as string;
    } else if (
      level === 'error' &&
      args.length === 1 &&
      args[0] === undefined
    ) {
      args.pop();
    }

    let text: string;
    let error: unknown;
    let data: LogData | undefined;
    if (isErrorLike(message)) {
      text = message.message;
      error = message;
    } else if (message && typeof message === 'object') {
      const { message: m, ...rest } = message as Record<string, unknown>;
      text = typeof m === 'string' ? m : 'Object logged';
      data = rest;
    } else {
      text = String(message);
    }

    const extra = args.filter((a) => a !== undefined);
    if (extra.length > 0) data = { ...data, params: extra };

    emit({ level, context, message: text, data, error, stack });
  }
}
