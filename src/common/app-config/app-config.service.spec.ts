import { Logger } from '@nestjs/common';
import Redis from 'ioredis';
import { Repository } from 'typeorm';
import { AppConfigService } from './app-config.service';
import {
  AppConfigServiceName,
  CONFIG_SNAPSHOT_REDIS_KEY,
} from './app-config.constants';
import { AppConfig } from './entities/app-config.entity';

/** 같은 테이블을 쓰는 다른 서비스 (enum 에 없으므로 문자열로) */
const OTHER_SERVICE = 'wallet' as AppConfigServiceName;

type Rows = Record<string, string | null>;

function createRepository(rows: Rows) {
  return {
    find: jest
      .fn()
      .mockResolvedValue(
        Object.entries(rows).map(([key, value]) => ({ key, value })),
      ),
  };
}

function createRedis(cached: string | null = null) {
  return {
    get: jest.fn().mockResolvedValue(cached),
    set: jest.fn().mockResolvedValue('OK'),
  };
}

function createService(
  repository: ReturnType<typeof createRepository>,
  redis: ReturnType<typeof createRedis>,
) {
  return new AppConfigService(
    repository as unknown as Repository<AppConfig>,
    redis as unknown as Redis,
  );
}

describe('AppConfigService.load', () => {
  let warnSpy: jest.SpyInstance;
  let logSpy: jest.SpyInstance;

  beforeEach(() => {
    warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    logSpy = jest.spyOn(Logger.prototype, 'log').mockImplementation();
  });

  afterEach(() => {
    warnSpy.mockRestore();
    logSpy.mockRestore();
  });

  it('uses Redis cache when present and valid (RDB is not queried)', async () => {
    const repository = createRepository({ PORT: '9999' });
    const redis = createRedis(
      JSON.stringify({
        version: 111,
        rows: { PORT: '4100', LOG_LEVEL: 'debug' },
      }),
    );
    const service = createService(repository, redis);

    await service.load();

    expect(repository.find).not.toHaveBeenCalled();
    expect(redis.set).not.toHaveBeenCalled();
    expect(service.getSource()).toBe('redis');
    expect(service.getVersion()).toBe(111);
    expect(service.get('PORT')).toBe(4100);
    expect(service.get('LOG_LEVEL')).toBe('debug');
  });

  it('loads from RDB on cache miss and caches it in Redis without TTL', async () => {
    const repository = createRepository({ PORT: '4200', LOG_LEVEL: 'warn' });
    const redis = createRedis(null);
    const service = createService(repository, redis);

    await service.load();

    expect(repository.find).toHaveBeenCalledTimes(1);
    expect(service.getSource()).toBe('rdb');
    expect(service.get('PORT')).toBe(4200);

    expect(redis.set).toHaveBeenCalledTimes(1);
    const [key, payload, ...args] = redis.set.mock.calls[0] as [
      string,
      string,
      ...string[],
    ];
    expect(key).toBe(CONFIG_SNAPSHOT_REDIS_KEY);
    expect(args).toEqual(['NX']); // EX/PX 없음 = TTL 없음
    expect(JSON.parse(payload)).toEqual({
      version: service.getVersion(),
      rows: { PORT: '4200', LOG_LEVEL: 'warn' },
    });
  });

  it('boots from RDB when Redis is down (get and set both fail)', async () => {
    const repository = createRepository({ PORT: '4300' });
    const redis = createRedis();
    redis.get.mockRejectedValue(new Error("Stream isn't writeable"));
    redis.set.mockRejectedValue(new Error("Stream isn't writeable"));
    const service = createService(repository, redis);

    await expect(service.load()).resolves.toBeUndefined();

    expect(service.getSource()).toBe('rdb');
    expect(service.get('PORT')).toBe(4300);
  });

  it('falls back to RDB when Redis cache is corrupted', async () => {
    const repository = createRepository({ PORT: '4400' });
    const service = createService(repository, createRedis('{not json'));

    await service.load();

    expect(service.getSource()).toBe('rdb');
    expect(service.get('PORT')).toBe(4400);
  });

  it('falls back to RDB when Redis cache fails validation', async () => {
    const repository = createRepository({ PORT: '4500' });
    const redis = createRedis(
      JSON.stringify({ version: 1, rows: { PORT: 'not-a-number' } }),
    );
    const service = createService(repository, redis);

    await service.load();

    expect(service.getSource()).toBe('rdb');
    expect(service.get('PORT')).toBe(4500);
  });

  it('refuses to start when RDB values are invalid', async () => {
    const repository = createRepository({ PORT: 'abc', LOG_LEVEL: 'trace' });
    const service = createService(repository, createRedis(null));

    await expect(service.load()).rejects.toThrow(/PORT=abc.*LOG_LEVEL=trace/);
  });

  it('keeps existing Redis cache when another instance wrote it first (NX)', async () => {
    const repository = createRepository({ PORT: '4600' });
    const redis = createRedis(null);
    redis.set.mockResolvedValue(null);
    const service = createService(repository, redis);

    await service.load();

    expect(service.get('PORT')).toBe(4600);
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('already exists'),
    );
  });
});

describe('AppConfigService.get', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation();
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('returns typed values with defaults, undefined for unset keys', async () => {
    const service = createService(
      createRepository({
        PORT: '4100',
        OTEL_TRACES_EXPORTER: 'otlp',
        INTERNAL_API_KEY: '',
      }),
      createRedis(null),
    );
    await service.load();

    expect(service.get<number>('PORT')).toBe(4100);
    expect(service.get<string>('OTEL_TRACES_EXPORTER')).toBe('otlp');
    expect(service.get<string>('OTEL_METRICS_EXPORTER')).toBe('none');
    expect(service.get('OTEL_EXPORTER_OTLP_ENDPOINT')).toBeUndefined();
    expect(service.get('INTERNAL_API_KEY')).toBeUndefined();
    expect(service.get('UNKNOWN_KEY')).toBeUndefined();
  });

  it('throws if used before load()', () => {
    const service = createService(createRepository({}), createRedis(null));

    expect(() => service.get('PORT')).toThrow(/not loaded/);
  });
});

describe('AppConfigService shared table (service column)', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation();
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('reads only service = dga_comm rows from RDB', async () => {
    const all = [
      { service: AppConfigServiceName.DGA_COMM, key: 'PORT', value: '4100' },
      { service: OTHER_SERVICE, key: 'PORT', value: '9999' },
      { service: OTHER_SERVICE, key: 'TX_ONLY', value: 'x' },
    ];
    const repository = {
      // TypeORM 처럼 where.service 로 거름
      find: jest.fn(
        (options?: { where?: { service?: AppConfigServiceName } }) =>
          Promise.resolve(
            all.filter(
              (r) =>
                !options?.where?.service || r.service === options.where.service,
            ),
          ),
      ),
    };
    const redis = createRedis(null);
    const service = new AppConfigService(
      repository as unknown as Repository<AppConfig>,
      redis as unknown as Redis,
    );

    await service.load();

    expect(repository.find).toHaveBeenCalledWith({
      where: { service: AppConfigServiceName.DGA_COMM },
    });
    expect(service.get('PORT')).toBe(4100);
    expect(service.get('TX_ONLY')).toBeUndefined();
    // Redis 캐시에도 dga_comm 행만 기록
    const [, written] = redis.set.mock.calls[0] as [string, string];
    const cached = JSON.parse(written) as { rows: Record<string, string> };
    expect(cached.rows).toEqual({ PORT: '4100' });
  });
});
