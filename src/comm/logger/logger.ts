/** 공통 로거. 자세한 설명은 docs/ 참고 */
import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import type { LoggerService } from '@nestjs/common';
import { isSpanContextValid, trace } from '@opentelemetry/api';
import type { Request } from 'express';
import type * as winston from 'winston';
import { maskData, maskText } from './masking';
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
}

// /**
//  * 서비스 이름 결정. 로그(Console prefix, audit 파일명)와 OTel(trace.ts) 이 같은 규칙을 쓴다.
//  *   SERVICE_NAME → npm_package_name → package.json 의 name → 'unknown-service'
//  */
// export function resolveServiceName(
//   env: NodeJS.ProcessEnv = process.env,
// ): string {
//   if (env.SERVICE_NAME) return env.SERVICE_NAME;
//   if (env.npm_package_name) return env.npm_package_name;
//   try {
//     const pkg = JSON.parse(
//       readFileSync(path.join(process.cwd(), 'package.json'), 'utf8'),
//     ) as { name?: unknown };
//     if (typeof pkg.name === 'string' && pkg.name) return pkg.name;
//   } catch {
//     // package.json 이 없거나 읽을 수 없으면 기본값
//   }
//   return 'unknown-service';
// }

/** 환경변수(SERVICE_NAME, LOG_LEVEL, LOG_DIR)로 설정을 만든다 */
export function loadLoggerConfig(
  env: NodeJS.ProcessEnv = process.env,
): LoggerConfig {
  const requested = env.LOG_LEVEL?.toLowerCase();
  let level: LogLevel = env.NODE_ENV === 'production' ? 'info' : 'debug';
  if (requested && (LOG_LEVELS as readonly string[]).includes(requested)) {
    level = requested as LogLevel;
  }
  return {
    service: 'service-name',
    //resolveServiceName(env),
    level,
    dir: path.resolve(env.LOG_DIR ?? 'logs'),
  };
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

/** 요청 시작 시각 기록 (duration_ms 계산용) */
export function markRequestStart(req: Request): void {
  if (!startTimes.has(req)) startTimes.set(req, process.hrtime.bigint());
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
    remote_ip: remoteIp(req),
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

/** 모든 로그가 거치는 곳. 공통 Schema 로 만들고 마스킹한다 */
function emit(entry: LogEntry): void {
  const logger = getRootLogger();
  if (!logger.isLevelEnabled(entry.level)) return;

  const record: Record<string, unknown> = {
    timestamp: new Date().toISOString(),
    level: entry.level,
    context: entry.context,
    message: maskText(entry.message),
  };

  // trace_id / span_id: 현재 OTel Span
  const span = trace.getActiveSpan()?.spanContext();
  if (span && isSpanContextValid(span)) {
    record.trace_id = span.traceId;
    record.span_id = span.spanId;
  }

  const stack =
    entry.stack ?? (isErrorLike(entry.error) ? entry.error.stack : undefined);
  if (stack) record.stack = maskText(stack);

  const data =
    entry.error === undefined
      ? entry.data
      : { ...entry.data, error: entry.error };
  if (data && Object.keys(data).length > 0) record.data = maskData(data);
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
  options: { data?: LogData; error?: unknown } = {},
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
  constructor(private readonly context: string = 'Application') {}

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
