import * as winston from 'winston';
import Transport from 'winston-transport';
import { jsonLineFormat, standardFormat } from './standard.format';

const MESSAGE = Symbol.for('message');

class MemoryTransport extends Transport {
  lines: string[] = [];
  override log(info: Record<symbol, string>, next: () => void): void {
    this.lines.push(info[MESSAGE]);
    next();
  }
}

function createLogger(level = 'debug') {
  const transport = new MemoryTransport({ format: jsonLineFormat() });
  const logger = winston.createLogger({
    level,
    format: standardFormat(),
    transports: [transport],
  });
  return { logger, transport };
}

describe('standardFormat', () => {
  it('공통 Schema 필드를 정해진 순서로 출력한다', () => {
    const { logger, transport } = createLogger();
    logger.log({
      level: 'info',
      message: 'Requesting key generation',
      context: 'SingleHsmKeyProvisionerService',
      http: { method: 'POST', path: '/api/v1/keys' },
      data: { curve: 'secp256k1', chain: 'eip155:80002', role: 'GAS_PAYER' },
      span_id: '00f067aa0ba902b7',
      trace_id: '4bf92f3577b34da6a3ce929d0e0e4736',
    });

    const parsed = JSON.parse(transport.lines[0]);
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
      data: { curve: 'secp256k1', chain: 'eip155:80002', role: 'GAS_PAYER' },
    });
    expect(new Date(parsed.timestamp).toISOString()).toBe(parsed.timestamp);
  });

  it('Schema 외 필드는 data 로 이동하고 마스킹한다', () => {
    const { logger, transport } = createLogger();
    logger.warn('Something happened', { apiKey: 'k', chainId: 1 });
    const parsed = JSON.parse(transport.lines[0]);
    expect(parsed.context).toBe('Application');
    expect(parsed.data).toEqual({ apiKey: '[REDACTED]', chainId: 1 });
  });

  it('http 필드의 query 도 마스킹한다', () => {
    const { logger, transport } = createLogger();
    logger.info('HTTP request completed', {
      context: 'HttpLogger',
      http: {
        remote_ip: '192.168.0.10',
        method: 'GET',
        path: '/api/v1/transfers',
        query: { page: '1', apiKey: 'k' },
        status_code: 200,
        duration_ms: 125,
      },
    });
    const parsed = JSON.parse(transport.lines[0]);
    expect(parsed.data).toBeUndefined();
    expect(parsed.http).toEqual({
      remote_ip: '192.168.0.10',
      method: 'GET',
      path: '/api/v1/transfers',
      query: { page: '1', apiKey: '[REDACTED]' },
      status_code: 200,
      duration_ms: 125,
    });
  });

  it('nest-winston 스타일 stack 배열을 문자열로 합치고 마스킹한다', () => {
    const { logger, transport } = createLogger();
    logger.error('Failed', {
      context: 'X',
      stack: ['Error: bad secret=abc\n    at foo (a.js:1:1)'],
    });
    const parsed = JSON.parse(transport.lines[0]);
    expect(parsed.stack).toBe(
      'Error: bad secret=[REDACTED]\n    at foo (a.js:1:1)',
    );
  });

  it('verbose 는 debug 로 정규화한다', () => {
    const { logger, transport } = createLogger('silly');
    logger.verbose('v');
    expect(JSON.parse(transport.lines[0]).level).toBe('debug');
  });
});
