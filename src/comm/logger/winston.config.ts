import { utilities as nestWinstonUtilities } from 'nest-winston';
import {
  createLogger,
  format,
  type Logform,
  type Logger,
  transports,
} from 'winston';
import DailyRotateFile from 'winston-daily-rotate-file';
import type { LoggerConfig } from './logger';

/** 파일 포맷: JSON 한 줄. deterministic: false = 필드 순서 유지 (알파벳 정렬 안 함) */
export const fileFormat: Logform.Format = format.json({
  deterministic: false,
} as Parameters<typeof format.json>[0]);

/** Console + application 파일(14일) + error 파일(30일) */
export function winstonLoggerConfig(config: LoggerConfig): Logger {
  return createLogger({
    level: config.level,
    transports: [
      new transports.Console({
        format: nestWinstonUtilities.format.nestLike(config.service),
      }),
      new DailyRotateFile({
        dirname: config.dir,
        filename: 'application-%DATE%.log',
        datePattern: 'YYYY-MM-DD',
        utc: true,
        zippedArchive: true,
        maxSize: '20m',
        maxFiles: '14d',
        format: fileFormat,
      }),
      new DailyRotateFile({
        level: 'error',
        dirname: config.dir,
        filename: 'error-%DATE%.log',
        datePattern: 'YYYY-MM-DD',
        utc: true,
        zippedArchive: true,
        maxSize: '20m',
        maxFiles: '30d',
        format: fileFormat,
      }),
    ],
  });
}
