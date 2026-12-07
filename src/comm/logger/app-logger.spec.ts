import { emitHttpLog, initLogger } from './app-logger';
import { loadLoggerConfig } from './logger.config';
import { createWinstonLogger } from './winston.config';

jest.mock('./winston.config', () => ({
  createWinstonLogger: jest.fn(),
}));

const fakeLogger = () => ({
  warn: jest.fn(),
  log: jest.fn(),
  close: jest.fn(),
  isLevelEnabled: jest.fn().mockReturnValue(true),
});

describe('initLogger - LOG_HTTP_EXCLUDE', () => {
  let logger: ReturnType<typeof fakeLogger>;

  beforeEach(() => {
    logger = fakeLogger();
    jest.mocked(createWinstonLogger).mockReturnValue(logger as never);
  });

  it('알 수 없는 필드가 있으면 기동 시 warn 로그를 남긴다', () => {
    initLogger(loadLoggerConfig({ LOG_HTTP_EXCLUDE: 'query,ip,foo' }));

    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith(
      'Unknown LOG_HTTP_EXCLUDE fields ignored',
      { context: 'LoggerConfig', data: { unknown: ['ip', 'foo'] } },
    );
  });

  it('알 수 없는 필드가 없으면 warn 로그를 남기지 않는다', () => {
    initLogger(loadLoggerConfig({ LOG_HTTP_EXCLUDE: 'remote_ip,query' }));
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('http 필드가 비어 있으면 로그에서 생략한다', () => {
    initLogger(loadLoggerConfig({}));
    emitHttpLog('info', 'HttpLogger', 'HTTP request completed', {});

    expect(logger.log).toHaveBeenCalledTimes(1);
    expect(logger.log.mock.calls[0][0]).not.toHaveProperty('http');
  });

  it('http 필드가 있으면 그대로 기록한다', () => {
    initLogger(loadLoggerConfig({}));
    emitHttpLog('info', 'HttpLogger', 'HTTP request completed', {
      status_code: 200,
    });

    expect(logger.log.mock.calls[0][0]).toMatchObject({
      http: { status_code: 200 },
    });
  });
});
