import { Logger } from '@nestjs/common';
import Redis from 'ioredis';
import { Repository } from 'typeorm';
import { ConfigCipher, isEncryptedValue } from '../crypto/config-cipher';
import {
  ConfigEffect,
  ConfigValue,
  getConfigDefinition,
} from './config.definitions';
import { RawConfigRows, validateConfigs } from './config.validator';
import { AppConfig } from './entities/app-config.entity';
import {
  APP_CONFIG_SERVICE,
  CONFIG_SNAPSHOT_REDIS_KEY,
} from './app-config.constants';
import { ConfigReloadResult } from './config-reload.result';

/**
 * 캐시에 있는 버전보다 새로울 때만 쓰는 Lua 스크립트 (비교와 쓰기를 원자적으로 처리)
 * KEYS[1]=캐시 키, ARGV[1]=저장할 JSON, ARGV[2]=저장할 버전 → 1: 씀, 0: 캐시가 같거나 더 최신
 */
const SET_IF_NEWER_SCRIPT = `
local current = redis.call('GET', KEYS[1])
if current then
  local ok, decoded = pcall(cjson.decode, current)
  if ok and type(decoded) == 'table' and tonumber(decoded.version) and tonumber(decoded.version) >= tonumber(ARGV[2]) then
    return 0
  end
end
redis.call('SET', KEYS[1], ARGV[1])
return 1
`;

/** Redis 에 저장하는 설정 캐시 형식 (TTL 없음) */
export interface CachedConfigSnapshot {
  /** 스냅샷 식별 버전 (생성 시각 ms). 인스턴스 간 비교에 사용 */
  version: number;
  /** RDB 원본 값. 읽을 때마다 현재 코드의 검증 규칙/기본값으로 다시 검증 */
  rows: RawConfigRows;
}

export type ConfigSource = 'redis' | 'rdb';

/** 설정이 바뀐 뒤 호출되는 리스너. 바뀐 키 목록을 받습니다. */
export type ConfigChangeListener = (changedKeys: readonly string[]) => void;

/**
 * Redis 캐시와 맞춘 결과
 * - applied:   캐시가 더 최신 → 캐시 값을 이 인스턴스에 반영
 * - pushed:    이 인스턴스가 더 최신이거나 캐시가 비어 있음 → 내 스냅샷을 캐시에 기록 (호출자가 전파)
 * - unchanged: 같은 버전
 * - failed:    Redis 오류 또는 캐시 값이 검증 실패 → 아무것도 바꾸지 않음
 */
export type CacheSyncOutcome = 'applied' | 'pushed' | 'unchanged' | 'failed';

interface ConfigSnapshot {
  version: number;
  source: ConfigSource;
  rows: Readonly<RawConfigRows>;
  values: Readonly<Record<string, ConfigValue>>;
}

/**
 * [AppConfigService] 런타임 설정 저장소
 *
 * - 기동 시: Redis 캐시 → (없거나 깨졌으면) RDB 순으로 읽고 검증한 뒤 메모리 스냅샷에 보관합니다.
 *   RDB 에서 읽었으면 Redis 에 TTL 없이 다시 캐싱합니다. Redis 장애 시에는 RDB 만으로 기동합니다.
 * - 런타임: get() 은 메모리 스냅샷만 동기적으로 읽습니다. 요청마다 Redis/RDB 를 조회하지 않습니다.
 * - RDB 를 직접 수정해도 재로딩(reload) 전까지는 반영되지 않습니다.
 * - app_configs 는 다른 서비스(tx-manager)와 공유하므로 service = 'wallet' 행만 읽습니다.
 * - 비밀값이 ENC(...) 면 검증 단계에서 cipher(CONFIG_ENCRYPTION_KEY)로 복호화합니다.
 *   RDB·Redis 캐시(rows)에는 ENC 그대로 두고, 평문은 메모리 스냅샷(values)에만 둡니다.
 *   복호화에 실패하면 검증 오류와 같이 처리합니다. (기동 중단 / 재로딩 거부)
 *
 * 다른 provider 보다 먼저 준비되도록 AppConfigModule 의 async factory 에서 load() 를 호출합니다.
 */
export class AppConfigService {
  private readonly logger = new Logger(AppConfigService.name);
  private snapshot: ConfigSnapshot | null = null;
  /** 재로딩을 한 번에 하나씩 실행하기 위한 직렬화 체인 */
  private reloadChain: Promise<unknown> = Promise.resolve();
  private readonly listeners = new Set<ConfigChangeListener>();

  constructor(
    private readonly repository: Repository<AppConfig>,
    private readonly redis: Redis,
    /** 생략하면 키 없음: 평문만 사용 가능 (테스트용) */
    private readonly cipher: ConfigCipher = ConfigCipher.fromKey(undefined),
  ) {}

  /** 기동 시 1회 호출. 유효한 설정을 하나도 얻지 못하면 예외를 던져 기동을 중단합니다. */
  async load(): Promise<void> {
    const cached = await this.readCache();
    if (cached) {
      const result = validateConfigs(cached.rows, this.cipher);
      if (result.ok) {
        this.apply(cached.version, 'redis', cached.rows, result.values);
        return;
      }
      this.logger.warn(
        `Redis config cache is invalid, falling back to RDB: ${this.formatErrors(result.errors)}`,
      );
    }

    const rows = await this.readRdb();
    const result = validateConfigs(rows, this.cipher);
    if (!result.ok) {
      throw new Error(
        `Invalid app_configs in RDB, cannot start: ${this.formatErrors(result.errors)}`,
      );
    }

    const version = Date.now();
    this.apply(version, 'rdb', rows, result.values);
    await this.writeCacheIfAbsent({ version, rows });
  }

  /**
   * 재로딩: RDB 재조회 → 검증 → Redis 갱신 → 메모리 스냅샷 교체.
   *
   * - 검증에 실패하면 아무것도 바꾸지 않고 실패 사유를 돌려줍니다. (기존 설정 유지)
   * - Redis 갱신에 실패해도 이 인스턴스에는 반영하고 cachePropagated=false 로 표시합니다.
   * - 동시에 여러 번 호출되면 순서대로 하나씩 실행합니다.
   */
  reload(): Promise<ConfigReloadResult> {
    const run = this.reloadChain.then(() => this.doReload());
    // 앞선 재로딩이 실패(예외)해도 다음 재로딩이 막히지 않도록 체인은 결과와 무관하게 이어갑니다.
    this.reloadChain = run.catch(() => undefined);
    return run;
  }

  /**
   * 설정 변경 리스너 등록. 재로딩으로 값이 바뀐 직후(스냅샷 교체 후) 바뀐 키 목록과 함께 호출됩니다.
   * 로거 레벨, 서킷 브레이커, keyId 캐시처럼 "한 번 만들어 두고 쓰는 것"을 갱신하는 데 사용합니다.
   * @returns 등록 해제 함수
   */
  onChange(listener: ConfigChangeListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * Redis 캐시와 버전을 비교해 맞춥니다. (다른 인스턴스의 변경 알림 수신, Redis 재연결 시 사용)
   * - 캐시가 더 최신이면 캐시 값을 검증해 반영하고 리스너를 호출합니다.
   * - 내 버전이 더 최신이거나 캐시가 없으면(Redis 장애 중 재로딩·기동) 내 스냅샷을 캐시에 씁니다.
   * 재로딩과 같은 체인에서 실행되므로 재로딩과 섞이지 않습니다.
   */
  syncWithCache(): Promise<CacheSyncOutcome> {
    const run = this.reloadChain.then(() => this.doSyncWithCache());
    this.reloadChain = run.catch(() => undefined);
    return run;
  }

  /** 메모리 스냅샷에서 동기 조회. 미설정 키는 undefined */
  get<T extends ConfigValue = ConfigValue>(key: string): T | undefined {
    return this.requireSnapshot().values[key] as T | undefined;
  }

  getVersion(): number {
    return this.requireSnapshot().version;
  }

  getSource(): ConfigSource {
    return this.requireSnapshot().source;
  }

  private async doReload(): Promise<ConfigReloadResult> {
    const previous = this.requireSnapshot();

    const rows = await this.readRdb();
    const result = validateConfigs(rows, this.cipher);
    if (!result.ok) {
      this.logger.warn(
        `Config reload rejected (keeping version=${previous.version}): ${this.formatErrors(result.errors)}`,
      );
      return {
        ok: false,
        version: previous.version,
        changedKeys: [],
        restartRequiredKeys: [],
        ignoredKeys: result.ignoredKeys,
        errors: result.errors,
        cachePropagated: false,
      };
    }

    const changedKeys = this.diffKeys(previous.values, result.values);
    const restartRequiredKeys = changedKeys.filter(
      (key) =>
        getConfigDefinition(key)?.effect === ConfigEffect.RESTART_REQUIRED,
    );

    // 변경이 없으면 버전을 유지합니다. (Redis 캐시가 비어 있었을 수 있으므로 캐시는 다시 씁니다)
    const version =
      changedKeys.length === 0
        ? previous.version
        : Math.max(Date.now(), previous.version + 1);

    const cachePropagated = await this.writeCache({ version, rows });
    this.apply(version, 'rdb', rows, result.values);

    if (changedKeys.length > 0) {
      this.logger.log(
        `Config reloaded: version ${previous.version} → ${version}, changed=[${changedKeys.join(', ')}]` +
          (restartRequiredKeys.length > 0
            ? `, restart required for [${restartRequiredKeys.join(', ')}]`
            : ''),
      );
      this.notifyListeners(changedKeys);
    }

    return {
      ok: true,
      version,
      changedKeys,
      restartRequiredKeys,
      ignoredKeys: result.ignoredKeys,
      errors: [],
      cachePropagated,
    };
  }

  private async doSyncWithCache(): Promise<CacheSyncOutcome> {
    const current = this.requireSnapshot();

    let raw: string | null;
    try {
      raw = await this.redis.get(CONFIG_SNAPSHOT_REDIS_KEY);
    } catch (err) {
      this.logger.warn(
        `Config sync skipped, Redis unavailable: ${(err as Error)?.message ?? err}`,
      );
      return 'failed';
    }

    let cached = raw ? this.parseCache(raw) : null;

    // 캐시가 없거나(깨졌거나) 내가 더 최신 → 내 스냅샷을 캐시에 기록
    if (!cached || cached.version < current.version) {
      const written = await this.writeCacheIfNewer({
        version: current.version,
        rows: { ...current.rows },
      });
      if (written === 'error') {
        return 'failed';
      }
      if (written === 'written') {
        this.logger.log(
          `Config cache restored from this instance (version=${current.version}${cached ? `, cache had ${cached.version}` : ', cache was empty'})`,
        );
        return 'pushed';
      }
      // 그 사이 다른 인스턴스가 더 최신 값을 기록함 → 그 값을 따라감
      try {
        const latest = await this.redis.get(CONFIG_SNAPSHOT_REDIS_KEY);
        cached = latest ? this.parseCache(latest) : null;
      } catch {
        return 'failed';
      }
      if (!cached) {
        return 'failed';
      }
    }

    if (cached.version === current.version) {
      return 'unchanged';
    }

    // 캐시가 더 최신 → 검증 후 반영
    const result = validateConfigs(cached.rows, this.cipher);
    if (!result.ok) {
      this.logger.warn(
        `Config sync rejected, newer cache (version=${cached.version}) is invalid: ${this.formatErrors(result.errors)}`,
      );
      return 'failed';
    }

    const changedKeys = this.diffKeys(current.values, result.values);
    this.apply(cached.version, 'redis', cached.rows, result.values);
    this.logger.log(
      `Config synced from cache: version ${current.version} → ${cached.version}, changed=[${changedKeys.join(', ')}]`,
    );
    if (changedKeys.length > 0) {
      this.notifyListeners(changedKeys);
    }
    return 'applied';
  }

  /** 리스너 하나가 실패해도 나머지 리스너와 재로딩 결과에는 영향을 주지 않습니다. */
  private notifyListeners(changedKeys: readonly string[]): void {
    for (const listener of this.listeners) {
      try {
        listener(changedKeys);
      } catch (err) {
        this.logger.error(
          `Config change listener failed: ${(err as Error)?.message ?? err}`,
        );
      }
    }
  }

  /** 추가·삭제·값 변경된 키 목록 (정렬) */
  private diffKeys(
    before: Readonly<Record<string, ConfigValue>>,
    after: Readonly<Record<string, ConfigValue>>,
  ): string[] {
    const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
    return [...keys].filter((key) => before[key] !== after[key]).sort();
  }

  private requireSnapshot(): ConfigSnapshot {
    if (!this.snapshot) {
      throw new Error('AppConfigService is not loaded yet');
    }
    return this.snapshot;
  }

  private apply(
    version: number,
    source: ConfigSource,
    rows: RawConfigRows,
    values: Record<string, ConfigValue>,
  ): void {
    // 스냅샷 전체를 한 번에 교체해, 읽는 쪽이 섞인 상태를 보지 않게 합니다.
    this.snapshot = Object.freeze({
      version,
      source,
      rows: Object.freeze({ ...rows }),
      values: Object.freeze({ ...values }),
    });
    const encrypted = Object.values(rows).filter(isEncryptedValue).length;
    this.logger.log(
      `Config loaded from ${source} (version=${version}, keys=${Object.keys(values).length}${
        encrypted > 0 ? `, encrypted=${encrypted}` : ''
      })`,
    );
  }

  private async readCache(): Promise<CachedConfigSnapshot | null> {
    let raw: string | null;
    try {
      raw = await this.redis.get(CONFIG_SNAPSHOT_REDIS_KEY);
    } catch (err) {
      this.logger.warn(
        `Redis unavailable, loading config from RDB: ${(err as Error)?.message ?? err}`,
      );
      return null;
    }
    if (!raw) {
      return null;
    }
    return this.parseCache(raw);
  }

  /** 캐시 문자열을 해석합니다. 형식이 깨졌으면 경고 후 null */
  private parseCache(raw: string): CachedConfigSnapshot | null {
    try {
      const parsed = JSON.parse(raw) as Partial<CachedConfigSnapshot>;
      if (
        typeof parsed.version !== 'number' ||
        !parsed.rows ||
        typeof parsed.rows !== 'object'
      ) {
        throw new Error('unexpected shape');
      }
      return { version: parsed.version, rows: parsed.rows };
    } catch (err) {
      this.logger.warn(
        `Redis config cache is corrupted, ignoring it: ${(err as Error)?.message ?? err}`,
      );
      return null;
    }
  }

  /** app_configs 에서 이 서비스(wallet) 행만 읽습니다. (tx-manager 등 다른 서비스 행은 제외) */
  private async readRdb(): Promise<RawConfigRows> {
    const entities = await this.repository.find({
      where: { service: APP_CONFIG_SERVICE },
    });
    const rows: RawConfigRows = {};
    for (const entity of entities) {
      rows[entity.key] = entity.value;
    }
    return rows;
  }

  /**
   * 기동 시 캐싱: TTL 없이 저장합니다.
   * NX: 그 사이 다른 인스턴스가 저장한 캐시(재로딩 결과 등)는 덮어쓰지 않습니다.
   */
  private async writeCacheIfAbsent(
    snapshot: CachedConfigSnapshot,
  ): Promise<void> {
    try {
      const result = await this.redis.set(
        CONFIG_SNAPSHOT_REDIS_KEY,
        JSON.stringify(snapshot),
        'NX',
      );
      if (result !== 'OK') {
        this.logger.warn(
          'Redis config cache already exists (written by another instance); kept existing cache',
        );
      }
    } catch (err) {
      this.logger.warn(
        `Failed to cache config in Redis (continuing with RDB values): ${(err as Error)?.message ?? err}`,
      );
    }
  }

  /**
   * 동기화 시 캐싱: 캐시가 더 오래됐거나 비어 있을 때만 씁니다. (여러 인스턴스가 동시에 써도 최신 값이 남음)
   */
  private async writeCacheIfNewer(
    snapshot: CachedConfigSnapshot,
  ): Promise<'written' | 'stale' | 'error'> {
    try {
      const result = await this.redis.eval(
        SET_IF_NEWER_SCRIPT,
        1,
        CONFIG_SNAPSHOT_REDIS_KEY,
        JSON.stringify(snapshot),
        String(snapshot.version),
      );
      return Number(result) === 1 ? 'written' : 'stale';
    } catch (err) {
      this.logger.warn(
        `Failed to restore Redis config cache: ${(err as Error)?.message ?? err}`,
      );
      return 'error';
    }
  }

  /** 재로딩 시 캐싱: TTL 없이 덮어씁니다. 성공 여부를 돌려줍니다. */
  private async writeCache(snapshot: CachedConfigSnapshot): Promise<boolean> {
    try {
      await this.redis.set(CONFIG_SNAPSHOT_REDIS_KEY, JSON.stringify(snapshot));
      return true;
    } catch (err) {
      this.logger.warn(
        `Failed to update Redis config cache (applied to this instance only): ${(err as Error)?.message ?? err}`,
      );
      return false;
    }
  }

  /** 오류 로그용. 비밀값의 value 는 validateConfigs 에서 이미 마스킹되어 있습니다. */
  private formatErrors(
    errors: { key: string; value: string; reason: string }[],
  ): string {
    return errors.map((e) => `${e.key}=${e.value} (${e.reason})`).join(', ');
  }
}
