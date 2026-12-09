import type { Request } from 'express';
import {
  buildHttpLogInfo,
  emitHttpLog,
  initLogger,
  loadLoggerConfig,
  markRequestStart,
} from '../logger';
import { winstonLoggerConfig } from '../winston.config';
jest.mock('../winston.config', () => ({
  winstonLoggerConfig: jest.fn(),
}));

const fakeLogger = () => ({
  log: jest.fn(),
  close: jest.fn(),
  isLevelEnabled: jest.fn().mockReturnValue(true),
});

describe('emitHttpLog', () => {
  let logger: ReturnType<typeof fakeLogger>;

  beforeEach(() => {
    logger = fakeLogger();
    jest.mocked(winstonLoggerConfig).mockReturnValue(logger as never);
    initLogger(loadLoggerConfig({}));
  });

  it('http 필드가 비어 있으면 로그에서 생략한다', () => {
    emitHttpLog('info', 'HttpLogger', 'HTTP request completed', {});

    expect(logger.log).toHaveBeenCalledTimes(1);
    expect(logger.log.mock.calls[0][0]).not.toHaveProperty('http');
  });

  it('http 필드가 있으면 그대로 기록한다', () => {
    emitHttpLog('info', 'HttpLogger', 'HTTP request completed', {
      status_code: 200,
    });

    expect(logger.log.mock.calls[0][0]).toMatchObject({
      http: { status_code: 200 },
    });
  });
});

const fakeReq = (query: Record<string, unknown> = {}): Request =>
  ({
    ip: '::ffff:192.168.0.10',
    method: 'POST',
    originalUrl: '/api/v1/keys?page=1',
    query,
  }) as unknown as Request;

describe('buildHttpLogInfo', () => {
  it('전체 필드를 Schema 순서대로 기록한다', () => {
    const req = fakeReq({ page: '1' });
    markRequestStart(req);
    const http = buildHttpLogInfo(req, 201);

    expect(Object.keys(http)).toEqual([
      'remote_ip',
      'method',
      'path',
      'query',
      'status_code',
      'duration_ms',
    ]);
    expect(http).toMatchObject({
      remote_ip: '192.168.0.10',
      method: 'POST',
      path: '/api/v1/keys',
      query: { page: '1' },
      status_code: 201,
    });
  });

  it('query 가 비어 있으면 생략한다', () => {
    expect(buildHttpLogInfo(fakeReq(), 200)).not.toHaveProperty('query');
  });
});
