import { EventEmitter } from 'events';
import { Logger } from '@nestjs/common';
import { createRedisClient } from './redis.factory';

/**
 * 실제 소켓을 열지 않도록 ioredis 를 가짜 클라이언트로 대체합니다.
 * (실제 연결 실패 시 ioredis 가 남기는 정리 타이머 때문에 Jest 워커가 종료되지 않는 문제 방지)
 */
class FakeRedis extends EventEmitter {
  static instances: FakeRedis[] = [];
  static connectShouldFail = false;

  status = 'wait';

  constructor(
    public readonly url: string,
    public readonly options: Record<string, unknown>,
  ) {
    super();
    FakeRedis.instances.push(this);
  }

  connect(): Promise<void> {
    if (FakeRedis.connectShouldFail) {
      this.status = 'reconnecting';
      return Promise.reject(new Error('connect ECONNREFUSED 127.0.0.1:6379'));
    }
    this.status = 'ready';
    this.emit('ready');
    return Promise.resolve();
  }

  disconnect(): void {
    this.status = 'end';
  }
}

jest.mock('ioredis', () => ({
  __esModule: true,
  default: jest.fn(
    (url: string, options: Record<string, unknown>) =>
      new FakeRedis(url, options),
  ),
}));

describe('createRedisClient', () => {
  let warnSpy: jest.SpyInstance;
  let logSpy: jest.SpyInstance;

  beforeEach(() => {
    FakeRedis.instances = [];
    FakeRedis.connectShouldFail = false;
    warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    logSpy = jest.spyOn(Logger.prototype, 'log').mockImplementation();
  });

  afterEach(() => {
    warnSpy.mockRestore();
    logSpy.mockRestore();
  });

  it('creates client with fail-fast options (no offline queue, lazy connect)', async () => {
    await createRedisClient('redis://:pw@127.0.0.1:6379/0', 'client');

    const [instance] = FakeRedis.instances;
    expect(instance.url).toBe('redis://:pw@127.0.0.1:6379/0');
    expect(instance.options).toMatchObject({
      lazyConnect: true,
      enableOfflineQueue: false,
      maxRetriesPerRequest: 1,
      connectTimeout: 3000,
      connectionName: 'dga_comm-client',
    });
  });

  it('does not throw when Redis is unreachable (boot continues with RDB)', async () => {
    FakeRedis.connectShouldFail = true;

    const client = await createRedisClient('redis://127.0.0.1:6379', 'test');

    expect(client.status).toBe('reconnecting');
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('initial connect failed'),
    );
  });

  it('logs connected with masked password', async () => {
    await createRedisClient('redis://:secret@127.0.0.1:6379/0', 'client');

    expect(logSpy).toHaveBeenCalledWith(
      expect.stringContaining('redis://:****@127.0.0.1:6379/0'),
    );
    expect(logSpy).not.toHaveBeenCalledWith(expect.stringContaining('secret'));
  });

  it('logs connection loss once, not on every retry error', async () => {
    const client = await createRedisClient('redis://127.0.0.1:6379', 'client');

    client.emit('error', new Error('ECONNRESET'));
    client.emit('error', new Error('ECONNREFUSED'));
    client.emit('error', new Error('ECONNREFUSED'));

    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('connection lost'),
    );
  });
});
