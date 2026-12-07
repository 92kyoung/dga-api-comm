import * as winston from 'winston';
import DailyRotateFile from 'winston-daily-rotate-file';
import { consoleFormat } from './formats/console.format';
import { jsonLineFormat, standardFormat } from './formats/standard.format';
import type { LoggerConfig } from './logger.config';

/**
 * 공통 Winston 설정.
 *
 * | 출력        | 포맷            | 위치                                  | 레벨        | 보관                     |
 * |-------------|-----------------|---------------------------------------|-------------|--------------------------|
 * | Console     | Nest 스타일     | stdout                                | LOG_LEVEL   | 런타임 환경              |
 * | Application | JSON Lines      | {LOG_DIR}/application-YYYY-MM-DD.log  | LOG_LEVEL¹  | 14일, 20MB 로테이션, gzip |
 * | Error       | JSON Lines      | {LOG_DIR}/error-YYYY-MM-DD.log        | error       | 30일, 20MB 로테이션, gzip |
 *
 * ¹ 운영: info 이상 / 로컬·테스트: debug 이상
 * ERROR 로그는 Application / Error 두 파일에 동일한 Schema·trace_id 로 기록된다.
 */
export function createWinstonLogger(config: LoggerConfig): winston.Logger {
  const rotateDefaults = {
    dirname: config.dir,
    datePattern: 'YYYY-MM-DD',
    utc: true,
    zippedArchive: true,
    maxSize: '20m',
    auditFile: `${config.dir}/.audit/${config.service}.json`,
    format: jsonLineFormat(),
  };

  return winston.createLogger({
    level: config.level,
    // 모든 Transport 공통: Schema 정규화 + 마스킹
    format: standardFormat(),
    exitOnError: false,
    transports: [
      new winston.transports.Console({
        level: config.level,
        format: consoleFormat(config.service),
      }),
      new DailyRotateFile({
        ...rotateDefaults,
        level: config.level,
        filename: 'application-%DATE%.log',
        maxFiles: '14d',
      }),
      new DailyRotateFile({
        ...rotateDefaults,
        auditFile: `${config.dir}/.audit/${config.service}-error.json`,
        level: 'error',
        filename: 'error-%DATE%.log',
        maxFiles: '30d',
      }),
    ],
  });
}
