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
import { getLogPolicy } from './log-policy';

/** 파일 포맷: JSON 한 줄. deterministic: false = 필드 순서 유지 (알파벳 정렬 안 함) */
export const fileFormat: Logform.Format = format.json({
  deterministic: false,
});

const omitService = format((info) => {
  delete info.service;
  return info;
});

/** Console + application 파일 + error 파일 (보관 기간은 로그 정책, 기본 14일 / 30일) */
export function winstonLoggerConfig(config: LoggerConfig): Logger {
  const { retention } = getLogPolicy();
  const console = new transports.Console({
    format: format.combine(
      omitService(),
      // prettyPrint: false = 부가 필드를 여러 줄 대신 JSON 한 줄로
      nestWinstonUtilities.format.nestLike(config.service, {
        prettyPrint: false,
      }),
    ),
  });
  if (config.files === false) {
    return createLogger({ level: config.level, transports: [console] });
  }
  return createLogger({
    level: config.level,
    transports: [
      console,
      new DailyRotateFile({
        dirname: config.dir,
        filename: 'application-%DATE%.log',
        datePattern: 'YYYY-MM-DD',
        utc: true,
        zippedArchive: true,
        maxSize: '20m',
        maxFiles: `${retention.applicationDays}d`,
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
        maxFiles: `${retention.errorDays}d`,
        format: fileFormat,
      }),
    ],
  });
}
