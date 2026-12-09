import { Logger } from '@nestjs/common';
import Redis from 'ioredis';
import { Repository } from 'typeorm';
import { AppConfigService } from './app-config.service';
import { CONFIG_SNAPSHOT_REDIS_KEY } from './app-config.constants';
import { AppConfig } from './entities/app-config.entity';

type Rows = Record<string, string | null>;

/** find() 가 호출될 때마다 현재 rows 를 돌려주는 가짜 Repository */
function createRepository(initial: Rows) {
  const state = { rows: { ...initial } };
  const repository = {
    find: jest.fn(() =>
      Promise.resolve(
        Object.entries(state.rows).map(([key, value]) => ({ key, value })),
      ),
    ),
  };
  return { state, repository };
}

function createRedis() {
  return {
    get: jest.fn().mockResolvedValue(null),
    set: jest.fn().mockResolvedValue('OK'),
  };
}

async function createLoadedService(initial: Rows) {
  const { state, repository } = createRepository(initial);
  const redis = createRedis();
  const service = new AppConfigService(
    repository as unknown as Repository<AppConfig>,
    redis as unknown as Redis,
  );
  await service.load();
  redis.set.mockClear();
  return { service, state, redis };
}

describe('AppConfigService.reload', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation();
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('applies changed values, bumps version and overwrites Redis cache without TTL', async () => {
    const { service, state, redis } = await createLoadedService({
      LOG_LEVEL: 'info',
    });
    const before = service.getVersion();

    state.rows.LOG_LEVEL = 'debug';
    const result = await service.reload();

    expect(result).toMatchObject({
      ok: true,
      changedKeys: ['LOG_LEVEL'],
      restartRequiredKeys: [],
      errors: [],
      cachePropagated: true,
    });
    expect(result.version).toBeGreaterThan(before);
    expect(service.getVersion()).toBe(result.version);
    expect(service.get('LOG_LEVEL')).toBe('debug');

    expect(redis.set).toHaveBeenCalledTimes(1);
    const [key, payload, ...args] = redis.set.mock.calls[0] as [
      string,
      string,
      ...string[],
    ];
    expect(key).toBe(CONFIG_SNAPSHOT_REDIS_KEY);
    expect(args).toEqual([]); // NX/EX 없음 = 덮어쓰기, TTL 없음
    expect(JSON.parse(payload)).toEqual({
      version: result.version,
      rows: { LOG_LEVEL: 'debug' },
    });
  });

  it('rejects invalid values and keeps the current snapshot', async () => {
    const { service, state, redis } = await createLoadedService({
      PORT: '4000',
      LOG_LEVEL: 'info',
    });
    const before = service.getVersion();

    state.rows.PORT = 'abc';
    state.rows.LOG_LEVEL = 'debug';
    const result = await service.reload();

    expect(result.ok).toBe(false);
    expect(result.errors).toEqual([
      expect.objectContaining({ key: 'PORT', value: 'abc' }),
    ]);
    expect(result.version).toBe(before);
    expect(result.cachePropagated).toBe(false);
    // 유효한 LOG_LEVEL 변경도 함께 거부됨 (전체 적용 또는 전체 거부)
    expect(service.get('PORT')).toBe(4000);
    expect(service.get('LOG_LEVEL')).toBe('info');
    expect(service.getVersion()).toBe(before);
    expect(redis.set).not.toHaveBeenCalled();
  });

  it('reports restart-required keys (PORT, GLOBAL_PREFIX, REDIS_KEY_PREFIX)', async () => {
    const { service, state } = await createLoadedService({
      PORT: '4000',
      GLOBAL_PREFIX: 'v3/wallet',
      HTTP_TIMEOUT_MS: '30000',
    });

    state.rows.PORT = '4100';
    state.rows.GLOBAL_PREFIX = 'v4/wallet';
    state.rows.HTTP_TIMEOUT_MS = '10000';
    const result = await service.reload();

    expect(result.changedKeys).toEqual([
      'GLOBAL_PREFIX',
      'HTTP_TIMEOUT_MS',
      'PORT',
    ]);
    expect(result.restartRequiredKeys).toEqual(['GLOBAL_PREFIX', 'PORT']);
  });

  it('returns an empty diff and keeps the version when nothing changed', async () => {
    const { service, redis } = await createLoadedService({ PORT: '4000' });
    const before = service.getVersion();

    const result = await service.reload();

    expect(result).toMatchObject({
      ok: true,
      version: before,
      changedKeys: [],
      restartRequiredKeys: [],
    });
    // 캐시가 비어 있었을 경우를 대비해 캐시는 다시 씀
    expect(redis.set).toHaveBeenCalledTimes(1);
  });

  it('treats removed rows and emptied values as changes (falls back to default)', async () => {
    const { service, state } = await createLoadedService({
      WEB3SIGNER_URL: 'http://10.0.0.1:9000',
      HTTP_TIMEOUT_MS: '10000',
    });

    delete state.rows.WEB3SIGNER_URL;
    state.rows.HTTP_TIMEOUT_MS = '';
    const result = await service.reload();

    expect(result.changedKeys).toEqual(['HTTP_TIMEOUT_MS', 'WEB3SIGNER_URL']);
    expect(service.get('WEB3SIGNER_URL')).toBeUndefined();
    expect(service.get('HTTP_TIMEOUT_MS')).toBe(30000);
  });

  it('applies to this instance even when Redis is down (cachePropagated=false)', async () => {
    const { service, state, redis } = await createLoadedService({
      LOG_LEVEL: 'info',
    });
    redis.set.mockRejectedValue(new Error("Stream isn't writeable"));

    state.rows.LOG_LEVEL = 'warn';
    const result = await service.reload();

    expect(result.ok).toBe(true);
    expect(result.cachePropagated).toBe(false);
    expect(service.get('LOG_LEVEL')).toBe('warn');
  });

  it('runs concurrent reloads one at a time', async () => {
    const { service, state, redis } = await createLoadedService({
      LOG_LEVEL: 'info',
    });
    let active = 0;
    let maxActive = 0;
    redis.set.mockImplementation(async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 10));
      active -= 1;
      return 'OK';
    });

    state.rows.LOG_LEVEL = 'debug';
    const [first, second] = await Promise.all([
      service.reload(),
      service.reload(),
    ]);

    expect(maxActive).toBe(1);
    expect(first.changedKeys).toEqual(['LOG_LEVEL']);
    expect(second.changedKeys).toEqual([]);
  });
});

describe('AppConfigService.onChange', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation();
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    jest.spyOn(Logger.prototype, 'error').mockImplementation();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('notifies listeners with changed keys after the snapshot is swapped', async () => {
    const { service, state } = await createLoadedService({ LOG_LEVEL: 'info' });
    const seen: { keys: readonly string[]; level: unknown }[] = [];
    service.onChange((keys) =>
      seen.push({ keys, level: service.get('LOG_LEVEL') }),
    );

    state.rows.LOG_LEVEL = 'debug';
    await service.reload();

    // 리스너가 호출될 때 이미 새 값을 읽을 수 있어야 함
    expect(seen).toEqual([{ keys: ['LOG_LEVEL'], level: 'debug' }]);
  });

  it('does not notify on rejected or no-op reloads', async () => {
    const { service, state } = await createLoadedService({ PORT: '4000' });
    const listener = jest.fn();
    service.onChange(listener);

    await service.reload(); // 변경 없음
    state.rows.PORT = 'abc';
    await service.reload(); // 검증 실패

    expect(listener).not.toHaveBeenCalled();
  });

  it('keeps reloading and calling other listeners when one listener throws', async () => {
    const { service, state } = await createLoadedService({ LOG_LEVEL: 'info' });
    const healthy = jest.fn();
    service.onChange(() => {
      throw new Error('boom');
    });
    service.onChange(healthy);

    state.rows.LOG_LEVEL = 'warn';
    const result = await service.reload();

    expect(result.ok).toBe(true);
    expect(healthy).toHaveBeenCalledWith(['LOG_LEVEL']);
  });

  it('stops notifying after unsubscribe', async () => {
    const { service, state } = await createLoadedService({ LOG_LEVEL: 'info' });
    const listener = jest.fn();
    const unsubscribe = service.onChange(listener);

    unsubscribe();
    state.rows.LOG_LEVEL = 'warn';
    await service.reload();

    expect(listener).not.toHaveBeenCalled();
  });
});
