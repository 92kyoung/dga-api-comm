/** 공통 로거. 자세한 설명은 docs/ 참고 */
import * as path from 'node:path';
import type { LoggerService } from '@nestjs/common';
import { isSpanContextValid, trace } from '@opentelemetry/api';
import type { Request } from 'express';
import type * as winston from 'winston';
import { CONFIG_DEFINITIONS } from '../app-config/config.definitions';
import {
  type ErrorField,
  isErrorLike,
  maskData,
  maskText,
  toErrorField,
} from './utils/masking';
import { SERVICE_NAME } from '../utils/service-name';
import { winstonLoggerConfig } from './winston.config';

// ===========================================================================
// 1. 설정
// ===========================================================================
export const LOG_LEVELS = ['error', 'warn', 'info', 'debug'] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

export interface LoggerConfig {
  service: string;
  level: LogLevel;
  dir: string;
  /** false 면 파일(application/error) 없이 Console 만 쓴다. 기본 true */
  files?: boolean;
}

/**
 * 기동 직후 기본 설정 (app_configs 기본값과 같음). 환경변수는 읽지 않는다.
 * AppConfigService 로드 후 LoggerModule 이 app_configs 의 LOG_LEVEL, LOG_DIR 로 맞춘다.
 * service 는 package.json 의 name (service-name.ts)
 */
export function loadLoggerConfig(): LoggerConfig {
  return {
    service: SERVICE_NAME,
    level: toLogLevel(String(CONFIG_DEFINITIONS.LOG_LEVEL.default)),
    dir: path.resolve(String(CONFIG_DEFINITIONS.LOG_DIR.default)),
    // Jest 실행 중에는 실제 logs/ 에 쓰지 않는다 (테스트 로그가 운영 로그와 섞이지 않게)
    files: process.env.JEST_WORKER_ID === undefined,
  };
}

/**
 * app_configs LOG_LEVEL(winston 레벨 7종)을 공통 로거 레벨(4종)로 맞춘다.
 *   http → info, verbose·silly → debug, 그 외(미설정 포함) → info
 */
export function toLogLevel(value: string | undefined): LogLevel {
  switch (value?.toLowerCase()) {
    case 'error':
      return 'error';
    case 'warn':
      return 'warn';
    case 'debug':
    case 'verbose':
    case 'silly':
      return 'debug';
    default:
      return 'info';
  }
}

// ===========================================================================
// 2. http 필드
// ===========================================================================

/** 로그의 `http` 필드 */
export interface HttpLogInfo {
  remote_ip?: string;
  method?: string;
  path?: string;
  query?: Record<string, unknown>;
  status_code?: number;
  duration_ms?: number;
}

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

/** 요청 정보로 `http` 필드를 만든다 */
export function buildHttpLogInfo(
  req: Request,
  statusCode: number,
): HttpLogInfo {
  const query = req.query as Record<string, unknown> | undefined;
  const start = startTimes.get(req);
  return {
    // TODO 필요한 경우 활성화
    // remote_ip: remoteIp(req), 
    method: req.method,
    path: req.originalUrl.split('?')[0],
    ...(query && Object.keys(query).length > 0 ? { query: { ...query } } : {}),
    status_code: statusCode,
    duration_ms:
      start === undefined
        ? 0
        : Math.round(Number(process.hrtime.bigint() - start) / 1e6),
  };
}

// ===========================================================================
// 3. Root logger (프로세스당 1개)
// ===========================================================================

export type LogData = Record<string, unknown>;

let rootLogger: winston.Logger | undefined;
let loggerConfig: LoggerConfig | undefined;

/** main.ts 에서 앱 생성 전에 1회 호출 */
export function setupLogger(): void {
  const config = getLoggerConfig();
  const logger = new AppLogger('Process');

  process.on('unhandledRejection', (reason) => {
    logger.error('Unhandled promise rejection', reason);
  });
  process.on('uncaughtException', (err) => {
    logger.error('Uncaught exception', err);
    void closeLogger().finally(() => process.exit(1));
  });

  new AppLogger('LoggerConfig').info('Logger initialized', {
    service: config.service,
    level: config.level,
    dir: config.dir,
  });
}

/** Root logger 생성 (테스트에서도 사용) */
export function initLogger(
  config: LoggerConfig = loadLoggerConfig(),
): winston.Logger {
  rootLogger?.close();
  loggerConfig = config;
  rootLogger = winstonLoggerConfig(config);
  return rootLogger;
}

export function getRootLogger(): winston.Logger {
  return rootLogger ?? initLogger();
}

export function getLoggerConfig(): LoggerConfig {
  if (!loggerConfig) initLogger();
  return loggerConfig as LoggerConfig;
}

/**
 * 실행 중 로그 레벨 변경 (예: DB 설정 재로딩). Console 과 application 파일에 적용된다.
 * 잘못된 값이거나 이미 같은 레벨이면 false
 */
export function setLogLevel(level: string): boolean {
  const next = level.toLowerCase();
  const config = getLoggerConfig();
  if (!(LOG_LEVELS as readonly string[]).includes(next)) return false;
  if (config.level === next) return false;
  config.level = next as LogLevel;
  getRootLogger().level = next;
  return true;
}

/** 로그 디렉터리 변경 (파일 transport 를 새로 만든다). 이미 같은 경로면 false */
export function setLogDir(dir: string): boolean {
  const config = getLoggerConfig();
  const next = path.resolve(dir);
  if (config.dir === next) return false;
  initLogger({ ...config, dir: next });
  return true;
}

/** 종료 시 남은 로그를 파일에 기록 */
export function closeLogger(): Promise<void> {
  const logger = rootLogger;
  if (!logger) return Promise.resolve();
  rootLogger = undefined;
  return new Promise((resolve) => {
    logger.on('finish', () => resolve());
    logger.end();
  });
}

/** `error` 필드를 만들 때의 옵션 (예외 필터용) */
export interface ErrorLogOptions {
  /** true 면 error.stack 을 남기지 않는다 (4xx) */
  omitStack?: boolean;
  /** error.code 를 이 값으로 (예: 응답 에러 코드 VALIDATION_ERROR) */
  errorCode?: string;
  /** error.message 를 이 값으로 (예: 클라이언트에 준 메시지) */
  errorMessage?: string;
}

interface LogEntry extends ErrorLogOptions {
  level: LogLevel;
  context: string;
  message: string;
  data?: LogData;
  error?: unknown;
  /** Nest 내부 로그가 넘긴 stack 문자열 (error(message, stack, context)) */
  stack?: string;
  http?: HttpLogInfo;
}

/** entry → `error` 필드. 예외도 stack 도 없으면 undefined */
function buildErrorField(entry: LogEntry): ErrorField | undefined {
  // TODO const withStack = !entry.omitStack;
  const withStack = false; // stack 임시 비활성화
  let field: ErrorField;

  if (entry.error !== undefined) {
    field = toErrorField(entry.error, withStack);
    if (withStack && !field.stack && entry.stack) {
      field.stack = maskText(entry.stack);
    }
  } else if (entry.stack) {
    // Nest 내부 로그: 예외 객체 없이 stack 문자열만 온다. 첫 줄 'TypeName: ...' 에서 type 을 얻는다
    const type = /^([\w$.]+)(?::|\r?\n|$)/.exec(entry.stack)?.[1] ?? 'Error';
    field = { type, message: maskText(entry.message) };
    if (withStack) field.stack = maskText(entry.stack);
  } else {
    return undefined;
  }

  if (entry.errorMessage) field.message = maskText(entry.errorMessage);
  if (entry.errorCode) field.code = entry.errorCode;
  return field;
}

/** 모든 로그가 거치는 곳. 공통 Schema 로 만들고 마스킹한다 */
function emit(entry: LogEntry): void {
  const logger = getRootLogger();
  if (!logger.isLevelEnabled(entry.level)) return;

  const record: Record<string, unknown> = {
    timestamp: new Date().toISOString(),
    level: entry.level,
    service: getLoggerConfig().service,
    context: entry.context,
    message: maskText(entry.message),
  };

  // trace_id / span_id: 현재 OTel Span
  const span = trace.getActiveSpan()?.spanContext();
  if (span && isSpanContextValid(span)) {
    record.trace_id = span.traceId;
    record.span_id = span.spanId;
  }

  if (entry.data && Object.keys(entry.data).length > 0) {
    record.data = maskData(entry.data);
  }
  const error = buildErrorField(entry);
  if (error) record.error = error;
  if (entry.http && Object.keys(entry.http).length > 0) {
    record.http = maskData(entry.http);
  }

  logger.log(record as winston.LogEntry);
}

/** `http` 필드를 포함한 로그 (미들웨어·예외 필터 전용) */
export function emitHttpLog(
  level: LogLevel,
  context: string,
  message: string,
  http: HttpLogInfo,
  options: { data?: LogData; error?: unknown } & ErrorLogOptions = {},
): void {
  emit({ level, context, message, http, ...options });
}

// ===========================================================================
// 4. AppLogger: 서비스 코드에서 사용하는 로거
// ===========================================================================

/**
 *   private readonly logger = new AppLogger(TransactionService.name);
 *   this.logger.info('Transaction submitted', { chainId, txHash });
 *   this.logger.error('Transaction submit failed', err, { chainId });
 */
export class AppLogger {
  constructor(private readonly context: string = 'Application') { }

  debug(message: string, data?: LogData): void {
    emit({ level: 'debug', context: this.context, message, data });
  }

  info(message: string, data?: LogData): void {
    emit({ level: 'info', context: this.context, message, data });
  }

  /** info 와 같음 */
  log(message: string, data?: LogData): void {
    this.info(message, data);
  }

  warn(message: string, data?: LogData): void {
    emit({ level: 'warn', context: this.context, message, data });
  }

  /** error 자리에 Error 가 아닌 객체만 넘기면 data 로 취급한다 */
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

// ===========================================================================
// 5. NestLoggerAdapter: Nest 내부 로그를 공통 Schema 로
// ===========================================================================

const looksLikeStack = (v: unknown): v is string =>
  typeof v === 'string' && /\n\s+at\s/.test(v);

/** NestFactory.create(AppModule, { logger: new NestLoggerAdapter() }) */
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

  /** log(message, context?) / error(message, stack?, context?) */
  private write(level: LogLevel, message: unknown, params: unknown[]): void {
    const last = params.at(-1);
    const context =
      typeof last === 'string' && !looksLikeStack(last) ? last : 'Nest';
    const stack = level === 'error' ? params.find(looksLikeStack) : undefined;
    const error = isErrorLike(message) ? message : undefined;
    emit({
      level,
      context,
      message: error ? error.message : String(message),
      error,
      stack,
    });
  }
}
