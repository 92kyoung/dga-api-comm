import { EventEmitter } from 'events';
import { Logger } from '@nestjs/common';
import Redis from 'ioredis';
import { Repository } from 'typeorm';
import { AppConfigService } from './app-config.service';
import { ConfigSyncService } from './config-sync.service';
import { CONFIG_SNAPSHOT_REDIS_KEY } from './app-config.constants';
import { AppConfig } from './entities/app-config.entity';

/**
 * 여러 인스턴스가 공유하는 가짜 Redis.
 * - store: GET/SET 저장소
 * - publish: 구독 중인 subscriber 에게 비동기로 전달 (실제 Redis 처럼 저장되지 않음)
 * - down=true 이면 모든 명령이 실패 (Redis 장애)
 */
class FakeRedisHub {
  store = new Map<string, string>();
  down = false;
  private readonly subscribers = new Set<FakeSubscriber>();

  client(): FakeClient {
    return new FakeClient(this);
  }

  subscriber(): FakeSubscriber {
    const sub = new FakeSubscriber(this);
    this.subscribers.add(sub);
    return sub;
  }

  deliver(channel: string, message: string): number {
    let count = 0;
    for (const sub of this.subscribers) {
      if (sub.channels.has(channel)) {
        count += 1;
        setImmediate(() => sub.emit('message', channel, message));
      }
    }
    return count;
  }

  assertUp(): void {
    if (this.down) {
      throw new Error(
        "Stream isn't writeable and enableOfflineQueue options is false",
      );
    }
  }
}

class FakeClient extends EventEmitter {
  status = 'ready';
  constructor(private readonly hub: FakeRedisHub) {
    super();
  }
  get(key: string): Promise<string | null> {
    return Promise.resolve().then(() => {
      this.hub.assertUp();
      return this.hub.store.get(key) ?? null;
    });
  }
  set(key: string, value: string): Promise<'OK' | null> {
    return Promise.resolve().then(() => {
      this.hub.assertUp();
      this.hub.store.set(key, value);
      return 'OK' as const;
    });
  }
  /** SET_IF_NEWER_SCRIPT 와 같은 동작: 캐시 버전이 더 낮거나 없을 때만 씀 */
  eval(
    _script: string,
    _numKeys: number,
    key: string,
    value: string,
    version: string,
  ): Promise<number> {
    return Promise.resolve().then(() => {
      this.hub.assertUp();
      const current = this.hub.store.get(key);
      if (current) {
        const parsed = JSON.parse(current) as { version: number };
        if (parsed.version >= Number(version)) {
          return 0;
        }
      }
      this.hub.store.set(key, value);
      return 1;
    });
  }
  publish(channel: string, message: string): Promise<number> {
    return Promise.resolve().then(() => {
      this.hub.assertUp();
      return this.hub.deliver(channel, message);
    });
  }
}

class FakeSubscriber extends EventEmitter {
  status = 'ready';
  channels = new Set<string>();
  constructor(private readonly hub: FakeRedisHub) {
    super();
  }
  subscribe(channel: string): Promise<number> {
    return Promise.resolve().then(() => {
      this.hub.assertUp();
      this.channels.add(channel);
      return this.channels.size;
    });
  }
}

/** 모든 인스턴스가 공유하는 app_configs (RDB) */
const db: { rows: Record<string, string | null> } = { rows: {} };

function createRepository() {
  return {
    find: jest.fn(() =>
      Promise.resolve(
        Object.entries(db.rows).map(([key, value]) => ({ key, value })),
      ),
    ),
  } as unknown as Repository<AppConfig>;
}

/** 지금까지 발생한 비동기 작업(setImmediate, Promise)이 모두 끝날 때까지 대기 */
const flush = () => new Promise((resolve) => setTimeout(resolve, 20));

async function startInstance(hub: FakeRedisHub) {
  const client = hub.client();
  const subscriber = hub.subscriber();
  const config = new AppConfigService(
    createRepository(),
    client as unknown as Redis,
  );
  await config.load();
  const sync = new ConfigSyncService(
    config,
    client as unknown as Redis,
    subscriber as unknown as Redis,
  );
  sync.onModuleInit();
  await flush();
  const changes: (readonly string[])[] = [];
  config.onChange((keys) => changes.push(keys));
  return { config, sync, client, subscriber, changes };
}

describe('ConfigSyncService', () => {
  let hub: FakeRedisHub;

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation();
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    hub = new FakeRedisHub();
    db.rows = { LOG_LEVEL: 'info', OTEL_TRACES_EXPORTER: 'none' };
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('propagates a reload to other instances via Pub/Sub', async () => {
    const a = await startInstance(hub);
    const b = await startInstance(hub);

    db.rows.LOG_LEVEL = 'debug';
    const result = await a.sync.reload();
    await flush();

    expect(result).toMatchObject({
      ok: true,
      changedKeys: ['LOG_LEVEL'],
      cachePropagated: true,
    });
    expect(a.config.get('LOG_LEVEL')).toBe('debug');
    expect(b.config.get('LOG_LEVEL')).toBe('debug');
    expect(b.config.getVersion()).toBe(a.config.getVersion());
    // B 에서도 변경 리스너가 호출되어 로거/브레이커/캐시가 갱신됨
    expect(b.changes).toEqual([['LOG_LEVEL']]);
  });

  it('ignores its own message', async () => {
    const a = await startInstance(hub);
    const syncSpy = jest.spyOn(a.config, 'syncWithCache');

    db.rows.LOG_LEVEL = 'debug';
    await a.sync.reload();
    await flush();

    expect(syncSpy).not.toHaveBeenCalled();
    expect(a.changes).toEqual([['LOG_LEVEL']]); // 재로딩 1회분만
  });

  it('applies only to the triggered instance when Redis is down (cachePropagated=false)', async () => {
    const a = await startInstance(hub);
    const b = await startInstance(hub);

    hub.down = true;
    db.rows.LOG_LEVEL = 'warn';
    const result = await a.sync.reload();
    await flush();

    expect(result.ok).toBe(true);
    expect(result.cachePropagated).toBe(false);
    expect(a.config.get('LOG_LEVEL')).toBe('warn');
    expect(b.config.get('LOG_LEVEL')).toBe('info');
  });

  it('pushes the newer local snapshot and notifies others when Redis comes back', async () => {
    const a = await startInstance(hub);
    const b = await startInstance(hub);

    // Redis 장애 중 A 에서 재로딩 → A 만 반영
    hub.down = true;
    db.rows.LOG_LEVEL = 'warn';
    await a.sync.reload();

    // Redis 복구 → A 의 재연결 이벤트로 캐시 복구 + 전파
    hub.down = false;
    a.client.emit('ready');
    await flush();

    const cached = JSON.parse(hub.store.get(CONFIG_SNAPSHOT_REDIS_KEY)!) as {
      version: number;
    };
    expect(cached.version).toBe(a.config.getVersion());
    expect(b.config.get('LOG_LEVEL')).toBe('warn');
    expect(b.config.getVersion()).toBe(a.config.getVersion());
  });

  it('catches up on reconnect when a change was missed', async () => {
    const a = await startInstance(hub);
    const b = await startInstance(hub);

    // B 가 구독을 놓친 상황 (끊겨 있던 동안 알림 유실)
    b.subscriber.channels.clear();
    db.rows.OTEL_TRACES_EXPORTER = 'otlp';
    await a.sync.reload();
    await flush();
    expect(b.config.get('OTEL_TRACES_EXPORTER')).toBe('none');

    // B 재연결 → 캐시 버전 비교로 따라잡기 + 재구독
    b.client.emit('ready');
    b.subscriber.emit('ready');
    await flush();

    expect(b.config.get('OTEL_TRACES_EXPORTER')).toBe('otlp');
    expect(b.changes).toEqual([['OTEL_TRACES_EXPORTER']]);
    expect(b.subscriber.channels.size).toBe(1);
  });

  it('never overwrites a newer cache with an older snapshot (concurrent reconnect)', async () => {
    const a = await startInstance(hub);
    const b = await startInstance(hub);

    // Redis 장애 중 A 만 재로딩 → A 가 더 최신, 그 뒤 캐시가 비워진 채 복구
    hub.down = true;
    db.rows.LOG_LEVEL = 'warn';
    await a.sync.reload();
    hub.down = false;
    hub.store.clear();

    // A 가 먼저 캐시를 채우고, 뒤늦게 B(옛 버전)가 재연결해도 캐시는 A 의 버전으로 남아야 함
    a.client.emit('ready');
    await flush();
    b.client.emit('ready');
    await flush();

    const cached = JSON.parse(hub.store.get(CONFIG_SNAPSHOT_REDIS_KEY)!) as {
      version: number;
    };
    expect(cached.version).toBe(a.config.getVersion());
    expect(b.config.get('LOG_LEVEL')).toBe('warn');
  });

  it('restores an empty cache on reconnect (booted without Redis)', async () => {
    const a = await startInstance(hub);
    hub.store.clear();

    a.client.emit('ready');
    await flush();

    expect(hub.store.has(CONFIG_SNAPSHOT_REDIS_KEY)).toBe(true);
  });

  it('keeps current config when the newer cache is invalid', async () => {
    const a = await startInstance(hub);
    hub.store.set(
      CONFIG_SNAPSHOT_REDIS_KEY,
      JSON.stringify({
        version: a.config.getVersion() + 1000,
        rows: { LOG_LEVEL: 'nope' },
      }),
    );

    a.client.emit('ready');
    await flush();

    expect(a.config.get('LOG_LEVEL')).toBe('info');
    expect(a.changes).toEqual([]);
  });

  it('does not publish when the reload is rejected', async () => {
    const a = await startInstance(hub);
    const publishSpy = jest.spyOn(a.client, 'publish');

    db.rows.LOG_LEVEL = 'nope';
    const result = await a.sync.reload();

    expect(result.ok).toBe(false);
    expect(publishSpy).not.toHaveBeenCalled();
  });
});
