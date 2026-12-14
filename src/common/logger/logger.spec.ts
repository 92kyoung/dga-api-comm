import { logs, SeverityNumber } from '@opentelemetry/api';
import {
  InMemoryLogRecordExporter,
  LoggerProvider,
  SimpleLogRecordProcessor,
} from '@opentelemetry/sdk-logs';
import type { Request } from 'express';
import {
  buildHttpLogInfo,
  isErrorLogged,
  markErrorLogged,
  markRequestStart,
} from './http-log.middleware';
import {
  AppLogger,
  closeLogger,
  emitHttpLog,
  getRootLogger,
  initLogger,
  loadLoggerConfig,
  NestLoggerAdapter,
  setLogLevel,
  toLogLevel,
} from './logger';
import {
  DEFAULT_LOG_POLICY,
  resolveLogPolicy,
  setLogPolicy,
} from './log-policy';

const MASK = DEFAULT_LOG_POLICY.masking.mask;

describe('logger', () => {
  let records: Record<string, unknown>[];

  beforeEach(() => {
    initLogger({ service: 'test', level: 'debug', dir: 'unused', files: false });
    records = [];
    jest.spyOn(getRootLogger(), 'log').mockImplementation((record: unknown) => {
      records.push(record as Record<string, unknown>);
      return getRootLogger();
    });
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    setLogPolicy(DEFAULT_LOG_POLICY);
    await closeLogger();
  });

  it('does not write log files while running under Jest', () => {
    expect(loadLoggerConfig().files).toBe(false);
  });

  describe('common schema', () => {
    it('writes the common fields and masks message and data', () => {
      new AppLogger('WalletService').info('login password=hunter2', {
        address: '0xabc',
        apiKey: 'k',
      });

      const [record] = records;
      expect(record).toMatchObject({
        level: 'info',
        service: 'test',
        context: 'WalletService',
        message: `login password=${MASK}`,
        data: { address: '0xabc', apiKey: MASK },
      });
      expect(typeof record.timestamp).toBe('string');
      expect(record).not.toHaveProperty('error');
      expect(record).not.toHaveProperty('http');
    });

    it('omits data when it is empty', () => {
      new AppLogger().info('hello', {});
      expect(records[0]).not.toHaveProperty('data');
      expect(records[0].context).toBe('Application');
    });

    it('drops logs below the current level', () => {
      expect(setLogLevel('warn')).toBe(true);
      new AppLogger().info('skipped');
      new AppLogger().warn('kept');
      expect(records.map((r) => r.message)).toEqual(['kept']);
    });
  });

  describe('log level', () => {
    it.each([
      ['error', 'error'],
      ['warn', 'warn'],
      ['http', 'info'],
      ['verbose', 'debug'],
      ['silly', 'debug'],
      [undefined, 'info'],
    ])('maps app_configs LOG_LEVEL %s to %s', (input, expected) => {
      expect(toLogLevel(input)).toBe(expected);
    });

    it('rejects unknown levels and unchanged levels', () => {
      expect(setLogLevel('trace')).toBe(false);
      expect(setLogLevel('debug')).toBe(false);
    });
  });

  describe('error field', () => {
    it('puts the exception in `error` with type/message/stack by default, without cause', () => {
      const cause = Object.assign(new Error('connect ETIMEDOUT 10.0.0.1:3100'), {
        name: 'AxiosError',
        code: 'ETIMEDOUT',
      });
      const err = new Error('Single HSM key generation failed', { cause });
      err.name = 'BadGatewayException';

      new AppLogger('Test').error('Key generation failed', err, {
        chain_id: 'eip155:1337',
      });

      const [record] = records;
      expect(record.data).toEqual({ chain_id: 'eip155:1337' });
      expect(record.error).toEqual({
        type: 'BadGatewayException',
        message: 'Single HSM key generation failed',
        stack: expect.stringContaining('BadGatewayException'),
      });
      expect(JSON.stringify(record.error)).not.toContain('ETIMEDOUT');
    });

    it('drops the error fields excluded by the policy', () => {
      setLogPolicy(
        resolveLogPolicy({ error: { excludeFields: ['stack', 'code'] } }),
      );
      const err = Object.assign(new Error('read ECONNRESET'), {
        code: 'ECONNRESET',
      });

      new AppLogger('Test').error('DB read failed', err);

      expect(records[0].error).toEqual({
        type: 'Error',
        message: 'read ECONNRESET',
      });
    });

    it('omits `error` when every field is excluded', () => {
      setLogPolicy(
        resolveLogPolicy({
          error: { excludeFields: ['type', 'message', 'code', 'stack'] },
        }),
      );
      new AppLogger('Test').error('failed', new Error('boom'));
      expect(records[0]).not.toHaveProperty('error');
    });

    it('records the stack of a Nest stack string when the policy allows it', () => {
      new NestLoggerAdapter().error(
        'Unable to connect to the database.',
        'error: password=hunter2\n    at Parser.parse (parser.js:1:1)',
        'TypeOrmModule',
      );
      const error = records[0].error as { stack?: string };
      expect(error.stack).toContain('at Parser.parse');
      expect(error.stack).not.toContain('hunter2');
    });

    it('treats a non-Error object in the error slot as data', () => {
      new AppLogger('Test').error('Request failed', { url: 'u', password: 'p' });

      expect(records[0].data).toEqual({ url: 'u', password: MASK });
      expect(records[0]).not.toHaveProperty('error');
    });

    it('keeps only type/message for non-Error values thrown with data', () => {
      const thrown = { response: { status: 404, data: { secret: 'x' } } };

      new AppLogger('Test').error('Request failed', thrown, { url: 'u' });

      expect(records[0].error).toEqual({
        type: 'Object',
        message: '[non-error value thrown]',
      });
      expect(JSON.stringify(records[0])).not.toContain('response');
    });

    it('applies filter options: errorCode, errorMessage', () => {
      const err = new Error('Bad Request Exception');
      err.name = 'BadRequestException';

      emitHttpLog(
        'error',
        'ExceptionFilter',
        'HTTP request failed',
        { method: 'POST', path: '/signatures', status_code: 400 },
        {
          error: err,
          omitStack: true,
          errorCode: 'VALIDATION_ERROR',
          errorMessage: 'Validation failed',
          data: { validation_errors: ['nonce는 필수입니다.'] },
        },
      );

      expect(records[0]).toMatchObject({
        data: { validation_errors: ['nonce는 필수입니다.'] },
        error: {
          type: 'BadRequestException',
          code: 'VALIDATION_ERROR',
          message: 'Validation failed',
        },
        http: { method: 'POST', path: '/signatures', status_code: 400 },
      });
      expect(records[0].error).not.toHaveProperty('stack');
    });
  });

  describe('NestLoggerAdapter', () => {
    it('uses the last string param as context', () => {
      new NestLoggerAdapter().log('Mapped {/accounts, POST} route', 'RouterExplorer');
      expect(records[0]).toMatchObject({
        level: 'info',
        context: 'RouterExplorer',
        message: 'Mapped {/accounts, POST} route',
      });
    });

    it('builds `error` from a Nest stack string', () => {
      new NestLoggerAdapter().error(
        'Unable to connect to the database.',
        'error: password authentication failed\n    at Parser.parse (parser.js:1:1)',
        'TypeOrmModule',
      );

      expect(records[0]).toMatchObject({
        level: 'error',
        context: 'TypeOrmModule',
        message: 'Unable to connect to the database.',
        error: { type: 'error', message: 'Unable to connect to the database.' },
      });
    });

    it('maps verbose to debug and fatal to error', () => {
      const adapter = new NestLoggerAdapter();
      adapter.verbose('v');
      adapter.fatal('f');
      expect(records.map((r) => r.level)).toEqual(['debug', 'error']);
      expect(records[0].context).toBe('Nest');
    });
  });

  describe('http field', () => {
    const request = (): Request =>
      ({
        ip: '::ffff:10.0.0.7',
        method: 'GET',
        originalUrl: '/v3/wallet/accounts?chainId=1',
        query: { chainId: '1' },
        socket: {},
      }) as unknown as Request;

    it('builds every field by default', () => {
      const req = request();
      expect(markRequestStart(req)).toBe(true);
      expect(markRequestStart(req)).toBe(false);

      const info = buildHttpLogInfo(req, 200);
      expect(info).toMatchObject({
        remote_ip: '10.0.0.7',
        method: 'GET',
        path: '/v3/wallet/accounts',
        query: { chainId: '1' },
        status_code: 200,
      });
      expect(typeof info.duration_ms).toBe('number');
    });

    it('drops the fields excluded by the policy', () => {
      setLogPolicy(
        resolveLogPolicy({ http: { excludeFields: ['remote_ip', 'query'] } }),
      );
      const info = buildHttpLogInfo(request(), 404);
      expect(info).not.toHaveProperty('remote_ip');
      expect(info).not.toHaveProperty('query');
      expect(info.status_code).toBe(404);
    });

    it('marks only the requests the exception filter logged', () => {
      const logged = request();
      const other = request();
      markErrorLogged(logged);
      expect(isErrorLogged(logged)).toBe(true);
      expect(isErrorLogged(other)).toBe(false);
    });
  });
  describe('OpenTelemetry logs', () => {
    const exporter = new InMemoryLogRecordExporter();

    beforeAll(() => {
      logs.setGlobalLoggerProvider(
        new LoggerProvider({
          processors: [new SimpleLogRecordProcessor({ exporter })],
        }),
      );
    });

    afterEach(() => exporter.reset());

    afterAll(() => logs.disable());

    it('sends the masked record as an OTel log', () => {
      new AppLogger('WalletService').warn('login password=hunter2', {
        apiKey: 'k',
      });

      const [log] = exporter.getFinishedLogRecords();
      expect(log.severityNumber).toBe(SeverityNumber.WARN);
      expect(log.severityText).toBe('WARN');
      expect(log.body).toBe(`login password=${MASK}`);
      expect(log.attributes).toEqual({
        context: 'WalletService',
        data: { apiKey: MASK },
      });
    });

    it('does not send logs below the log level', () => {
      setLogLevel('info');
      new AppLogger('WalletService').debug('hidden');
      expect(exporter.getFinishedLogRecords()).toHaveLength(0);
    });
  });
});
