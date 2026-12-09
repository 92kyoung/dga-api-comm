import { trace } from '@opentelemetry/api';
import { NodeSDK } from '@opentelemetry/sdk-node';
import * as winston from 'winston';
import Transport from 'winston-transport';
import {
  AppLogger,
  emitHttpLog,
  initLogger,
  loadLoggerConfig,
  NestLoggerAdapter,
} from '../logger';
import { fileFormat, winstonLoggerConfig } from '../winston.config';

jest.mock('../winston.config', () => ({
  ...jest.requireActual<typeof import('../winston.config')>(
    '../winston.config',
  ),
  winstonLoggerConfig: jest.fn(),
}));

const MESSAGE = Symbol.for('message');

/** 파일 Transport 와 같은 JSON Lines 포맷으로 메모리에 기록 */
class MemoryTransport extends Transport {
  lines: string[] = [];
  override log(info: Record<symbol, string>, next: () => void): void {
    this.lines.push(info[MESSAGE]);
    next();
  }
}

let transport: MemoryTransport;
const lastLog = () =>
  JSON.parse(transport.lines.at(-1) as string) as Record<string, unknown>;

beforeEach(() => {
  transport = new MemoryTransport({ format: fileFormat });
  jest
    .mocked(winstonLoggerConfig)
    .mockReturnValue(
      winston.createLogger({ level: 'debug', transports: [transport] }),
    );
  initLogger(loadLoggerConfig({ LOG_LEVEL: 'debug' }));
});

// 운영에서는 trace.ts 가 OTel 을 시작하고 요청마다 Span 을 만든다. 테스트에서는 Span 을 직접 만든다.
const otel = new NodeSDK({
  instrumentations: [],
  spanProcessors: [
    {
      onStart: () => undefined,
      onEnd: () => undefined,
      forceFlush: () => Promise.resolve(),
      shutdown: () => Promise.resolve(),
    },
  ],
});
beforeAll(() => otel.start());
afterAll(() => otel.shutdown());

describe('로그 출력 (공통 Schema)', () => {
  it('공통 Schema 필드를 정해진 순서로 출력하고, 현재 OTel Span 의 trace_id / span_id 를 넣는다', () => {
    const { traceId, spanId } = trace
      .getTracer('test')
      .startActiveSpan('request', (span) => {
        emitHttpLog(
          'info',
          'SingleHsmKeyProvisionerService',
          'Requesting key generation',
          { method: 'POST', path: '/api/v1/keys' },
          { data: { curve: 'secp256k1', role: 'GAS_PAYER' } },
        );
        span.end();
        return span.spanContext();
      });

    const parsed = lastLog();
    expect(Object.keys(parsed)).toEqual([
      'timestamp',
      'level',
      'context',
      'message',
      'trace_id',
      'span_id',
      'data',
      'http',
    ]);
    expect(parsed).toMatchObject({
      level: 'info',
      context: 'SingleHsmKeyProvisionerService',
      message: 'Requesting key generation',
      trace_id: traceId,
      span_id: spanId,
      data: { curve: 'secp256k1', role: 'GAS_PAYER' },
    });
    expect(new Date(parsed.timestamp as string).toISOString()).toBe(
      parsed.timestamp,
    );
  });

  it('값이 없는 필드(trace_id, data, http 등)는 생략한다', () => {
    new AppLogger('X').info('Started', {});
    expect(Object.keys(lastLog())).toEqual([
      'timestamp',
      'level',
      'context',
      'message',
    ]);
  });

  it('data 를 필드명 기준으로 마스킹한다', () => {
    new AppLogger('X').warn('Something happened', { apiKey: 'k', chainId: 1 });
    expect(lastLog().data).toEqual({ apiKey: '[REDACTED]', chainId: 1 });
  });

  it('http 필드의 query 도 마스킹한다', () => {
    emitHttpLog('info', 'HttpLogger', 'HTTP request completed', {
      method: 'GET',
      query: { page: '1', apiKey: 'k' },
      status_code: 200,
    });
    expect(lastLog().http).toEqual({
      method: 'GET',
      query: { page: '1', apiKey: '[REDACTED]' },
      status_code: 200,
    });
  });

  it('error 는 stack 을 최상위로, 예외 정보는 data.error 로 기록하고 둘 다 마스킹한다', () => {
    const err = new Error('bad secret=abc');
    new AppLogger('X').error('Failed', err, { chainId: 1 });

    const parsed = lastLog();
    expect(parsed.stack).toMatch(/^Error: bad secret=\[REDACTED\]\n\s+at /);
    expect(parsed.data).toEqual({
      chainId: 1,
      error: { name: 'Error', message: 'bad secret=[REDACTED]' },
    });
  });

  it('Nest 프레임워크 로그: message 를 마스킹하고 verbose 는 debug 로 기록한다', () => {
    const nest = new NestLoggerAdapter();
    nest.log('connect password=1234', 'TypeOrm');
    expect(lastLog()).toMatchObject({
      level: 'info',
      context: 'TypeOrm',
      message: 'connect password=[REDACTED]',
    });

    nest.verbose('v', 'X');
    expect(lastLog().level).toBe('debug');
  });

  it('Nest 프레임워크 로그: error(message, stack, context) 의 stack 과 context 를 기록한다', () => {
    const stack = ['Error: boom', '    at foo (a.js:1:1)'].join('\n');
    new NestLoggerAdapter().error('Request failed', stack, 'ExceptionsHandler');
    expect(lastLog()).toMatchObject({
      level: 'error',
      context: 'ExceptionsHandler',
      message: 'Request failed',
      stack,
    });
  });

  it('설정 레벨보다 낮은 로그는 기록하지 않는다', () => {
    jest
      .mocked(winstonLoggerConfig)
      .mockReturnValue(
        winston.createLogger({ level: 'info', transports: [transport] }),
      );
    initLogger(loadLoggerConfig({ LOG_LEVEL: 'info' }));

    new AppLogger('X').debug('hidden');
    expect(transport.lines).toHaveLength(0);
  });
});
