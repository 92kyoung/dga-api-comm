import { EventEmitter } from 'events';
import { INestApplication, Logger, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import Redis from 'ioredis';
import request from 'supertest';
import { App } from 'supertest/types';
import { Repository } from 'typeorm';
import { ConfigCipher } from '../../crypto/config-cipher';
import { HttpExceptionFilter } from '../../filters/http-exception.filter';
import { TransformInterceptor } from '../../interceptors/transform.interceptor';
import { REDIS_CLIENT, REDIS_SUBSCRIBER } from '../../redis/redis.constants';
import { AppConfigServiceName } from '../app-config.constants';
import { AppConfigService } from '../app-config.service';
import { ConfigSyncService } from '../config-sync.service';
import { AppConfig } from '../entities/app-config.entity';
import { AdminApiKeyGuard } from './admin-api-key.guard';
import { AppConfigAdminController } from './app-config-admin.controller';
import { AppConfigAdminService } from './app-config-admin.service';

const ADMIN_KEY = 'admin-secret';
const ENCRYPTION_KEY = ConfigCipher.generateKey();

/** 메모리 app_configs (service + key 로 구분, TypeORM 의 where 조건을 흉내냄) */
class FakeRepository {
  private store = new Map<string, AppConfig>();

  private id(service: AppConfigServiceName, key: string): string {
    return `${service}/${key}`;
  }

  /** wallet 행만 key → row 로 (기존 테스트 호환) */
  get rows(): Map<string, AppConfig> {
    return new Map(
      [...this.store.values()]
        .filter((r) => r.service === AppConfigServiceName.WALLET)
        .map((r) => [r.key, r]),
    );
  }

  /** 특정 서비스의 행 조회 */
  rowOf(service: AppConfigServiceName, key: string): AppConfig | undefined {
    return this.store.get(this.id(service, key));
  }

  seed(
    values: Record<string, string | null>,
    service: AppConfigServiceName = AppConfigServiceName.WALLET,
  ): void {
    for (const [key, value] of Object.entries(values)) {
      this.store.set(
        this.id(service, key),
        this.create({ service, key, value }),
      );
    }
  }
  find(options?: {
    where?: { service?: AppConfigServiceName };
  }): Promise<AppConfig[]> {
    const service = options?.where?.service;
    return Promise.resolve(
      [...this.store.values()]
        .filter((r) => service === undefined || r.service === service)
        .map((r) => ({ ...r })),
    );
  }
  findOneBy(where: {
    service?: AppConfigServiceName;
    key: string;
  }): Promise<AppConfig | null> {
    const match = [...this.store.values()].find(
      (r) =>
        r.key === where.key &&
        (where.service === undefined || r.service === where.service),
    );
    return Promise.resolve(match ? { ...match } : null);
  }
  create(partial: Partial<AppConfig>): AppConfig {
    const now = new Date();
    return {
      // DB 기본값과 같게: service 를 안 주면 'wallet'
      service: partial.service ?? AppConfigServiceName.WALLET,
      key: partial.key ?? '',
      value: partial.value ?? null,
      description: partial.description ?? null,
      createdAt: now,
      updatedAt: now,
    };
  }
  save(entity: AppConfig): Promise<AppConfig> {
    const saved = { ...entity, updatedAt: new Date() };
    this.store.set(this.id(entity.service, entity.key), saved);
    return Promise.resolve(saved);
  }
}

/** 명령용 Redis (down=true 면 모든 명령 실패) */
class FakeRedis extends EventEmitter {
  status = 'ready';
  down = false;
  store = new Map<string, string>();
  private check(): void {
    if (this.down) throw new Error('Redis is down');
  }
  get(key: string) {
    return Promise.resolve().then(() => {
      this.check();
      return this.store.get(key) ?? null;
    });
  }
  set(key: string, value: string) {
    return Promise.resolve().then(() => {
      this.check();
      this.store.set(key, value);
      return 'OK';
    });
  }
  publish() {
    return Promise.resolve().then(() => {
      this.check();
      return 0;
    });
  }
}

class FakeSubscriber extends EventEmitter {
  status = 'ready';
  subscribe() {
    return Promise.resolve(1);
  }
}

interface ConfigItemBody {
  key: string;
  rdbValue: string | null;
  appliedValue: string | number | boolean | null;
  pendingReload: boolean;
}

describe('AppConfigAdminController (HTTP)', () => {
  let app: INestApplication<App>;
  let repository: FakeRepository;
  let redis: FakeRedis;

  /** encryptionKey 를 주면 CONFIG_ENCRYPTION_KEY 가 설정된 서버로 기동 */
  async function start(
    seed: Record<string, string | null>,
    encryptionKey?: string,
  ) {
    repository = new FakeRepository();
    repository.seed(seed);
    redis = new FakeRedis();
    const cipher = ConfigCipher.fromKey(encryptionKey);

    const appConfig = new AppConfigService(
      repository as unknown as Repository<AppConfig>,
      redis as unknown as Redis,
      cipher,
    );
    await appConfig.load();

    const moduleRef = await Test.createTestingModule({
      controllers: [AppConfigAdminController],
      providers: [
        { provide: AppConfigService, useValue: appConfig },
        { provide: getRepositoryToken(AppConfig), useValue: repository },
        { provide: REDIS_CLIENT, useValue: redis },
        { provide: REDIS_SUBSCRIBER, useValue: new FakeSubscriber() },
        { provide: ConfigCipher, useValue: cipher },
        ConfigSyncService,
        AppConfigAdminService,
        AdminApiKeyGuard,
      ],
    }).compile();

    app = moduleRef.createNestApplication();
    // main.ts 와 같은 전역 설정
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, transform: true }),
    );
    app.useGlobalFilters(new HttpExceptionFilter());
    app.useGlobalInterceptors(new TransformInterceptor());
    await app.init();
  }

  const http = () => request(app.getHttpServer());

  function findItem(body: unknown, key: string): ConfigItemBody | undefined {
    const { data } = body as { data: { configs: ConfigItemBody[] } };
    return data.configs.find((c) => c.key === key);
  }

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation();
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    jest.spyOn(Logger.prototype, 'error').mockImplementation();
  });

  afterEach(async () => {
    await app?.close();
    jest.restoreAllMocks();
  });

  describe('auth', () => {
    it('returns 503 when INTERNAL_API_KEY is not registered', async () => {
      await start({ LOG_LEVEL: 'info' });

      const res = await http()
        .get('/admin/configs')
        .set('x-admin-api-key', 'anything');

      expect(res.status).toBe(503);
    });

    it('returns 401 without the header or with a wrong key', async () => {
      await start({ INTERNAL_API_KEY: ADMIN_KEY });

      expect((await http().get('/admin/configs')).status).toBe(401);
      expect(
        (
          await http()
            .post('/admin/configs/reload')
            .set('x-admin-api-key', 'wrong')
        ).status,
      ).toBe(401);
    });
  });

  describe('GET /admin/configs', () => {
    it('lists RDB and applied values with secrets masked', async () => {
      await start({
        INTERNAL_API_KEY: ADMIN_KEY,
        LOG_LEVEL: 'warn',
        UNKNOWN_KEY: 'x',
      });

      const res = await http()
        .get('/admin/configs')
        .set('x-admin-api-key', ADMIN_KEY);

      expect(res.status).toBe(200);
      const text = JSON.stringify(res.body);
      expect(text).not.toContain(ADMIN_KEY);
      expect(findItem(res.body, 'INTERNAL_API_KEY')).toMatchObject({
        rdbValue: '********',
        appliedValue: '********',
        pendingReload: false,
      });
      expect(findItem(res.body, 'LOG_LEVEL')).toMatchObject({
        rdbValue: 'warn',
        appliedValue: 'warn',
      });
      // RDB 행이 없는 키는 기본값으로 적용 중
      expect(findItem(res.body, 'PORT')).toMatchObject({
        rdbValue: null,
        appliedValue: 4000,
        pendingReload: false,
      });
      expect(findItem(res.body, 'UNKNOWN_KEY')).toMatchObject({
        unknown: true,
        pendingReload: false,
      });
    });
  });

  describe('PUT /admin/configs/:key → POST /admin/configs/reload', () => {
    it('updates only the RDB until the reload trigger', async () => {
      await start({ INTERNAL_API_KEY: ADMIN_KEY, LOG_LEVEL: 'info' });

      const put = await http()
        .put('/admin/configs/LOG_LEVEL')
        .set('x-admin-api-key', ADMIN_KEY)
        .send({ value: 'debug' });
      expect(put.status).toBe(200);
      expect(put.body).toMatchObject({
        success: true,
        data: { key: 'LOG_LEVEL', rdbValue: 'debug', pendingReload: true },
      });

      // 아직 반영 전
      const before = await http()
        .get('/admin/configs')
        .set('x-admin-api-key', ADMIN_KEY);
      expect(findItem(before.body, 'LOG_LEVEL')).toMatchObject({
        rdbValue: 'debug',
        appliedValue: 'info',
        pendingReload: true,
      });

      const reload = await http()
        .post('/admin/configs/reload')
        .set('x-admin-api-key', ADMIN_KEY);
      expect(reload.status).toBe(200);
      expect(reload.body).toMatchObject({
        success: true,
        data: {
          ok: true,
          changedKeys: ['LOG_LEVEL'],
          restartRequiredKeys: [],
          cachePropagated: true,
        },
      });

      const after = await http()
        .get('/admin/configs')
        .set('x-admin-api-key', ADMIN_KEY);
      expect(findItem(after.body, 'LOG_LEVEL')).toMatchObject({
        appliedValue: 'debug',
        pendingReload: false,
      });
    });

    it('reports restart-required keys', async () => {
      await start({ INTERNAL_API_KEY: ADMIN_KEY });

      await http()
        .put('/admin/configs/PORT')
        .set('x-admin-api-key', ADMIN_KEY)
        .send({ value: '4100' });
      const reload = await http()
        .post('/admin/configs/reload')
        .set('x-admin-api-key', ADMIN_KEY);

      expect(reload.body).toMatchObject({
        data: { ok: true, restartRequiredKeys: ['PORT'] },
      });
    });

    it('creates a WEB3SIGNER_URL_<chainId> row', async () => {
      await start({ INTERNAL_API_KEY: ADMIN_KEY });

      const put = await http()
        .put('/admin/configs/WEB3SIGNER_URL_1337')
        .set('x-admin-api-key', ADMIN_KEY)
        .send({ value: 'http://signer:9000', description: 'local chain' });

      expect(put.status).toBe(200);
      expect(repository.rows.get('WEB3SIGNER_URL_1337')).toMatchObject({
        value: 'http://signer:9000',
        description: 'local chain',
      });
    });

    it('rejects invalid values, unknown keys and emptying INTERNAL_API_KEY', async () => {
      await start({ INTERNAL_API_KEY: ADMIN_KEY, LOG_LEVEL: 'info' });
      const put = (key: string, body: object) =>
        http()
          .put(`/admin/configs/${key}`)
          .set('x-admin-api-key', ADMIN_KEY)
          .send(body);

      expect((await put('LOG_LEVEL', { value: 'loud' })).status).toBe(400);
      expect((await put('PORT', { value: '70000' })).status).toBe(400);
      expect((await put('LOG_LEVEL', {})).status).toBe(400);
      expect((await put('NOT_A_KEY', { value: '1' })).status).toBe(404);
      expect((await put('INTERNAL_API_KEY', { value: '' })).status).toBe(400);
      expect(repository.rows.get('LOG_LEVEL')?.value).toBe('info');
    });

    it('allows clearing a value (null → default after reload)', async () => {
      await start({ INTERNAL_API_KEY: ADMIN_KEY, LOG_LEVEL: 'warn' });

      await http()
        .put('/admin/configs/LOG_LEVEL')
        .set('x-admin-api-key', ADMIN_KEY)
        .send({ value: null });
      await http()
        .post('/admin/configs/reload')
        .set('x-admin-api-key', ADMIN_KEY);

      const res = await http()
        .get('/admin/configs')
        .set('x-admin-api-key', ADMIN_KEY);
      expect(findItem(res.body, 'LOG_LEVEL')).toMatchObject({
        rdbValue: null,
        appliedValue: 'info',
      });
    });
  });

  describe('POST /admin/configs/reload', () => {
    it('rejects an invalid RDB edit and keeps the current config', async () => {
      await start({ INTERNAL_API_KEY: ADMIN_KEY, PORT: '4000' });
      // RDB 를 직접 잘못 수정한 상황
      repository.seed({ PORT: 'abc' });

      const reload = await http()
        .post('/admin/configs/reload')
        .set('x-admin-api-key', ADMIN_KEY);

      expect(reload.status).toBe(200);
      expect(reload.body).toMatchObject({
        data: {
          ok: false,
          errors: [{ key: 'PORT', value: 'abc' }],
        },
      });

      const res = await http()
        .get('/admin/configs')
        .set('x-admin-api-key', ADMIN_KEY);
      expect(findItem(res.body, 'PORT')).toMatchObject({
        rdbValue: 'abc',
        appliedValue: 4000,
        pendingReload: true,
      });
    });

    it('returns cachePropagated=false when Redis is down', async () => {
      await start({ INTERNAL_API_KEY: ADMIN_KEY, LOG_LEVEL: 'info' });
      repository.seed({ LOG_LEVEL: 'debug' });
      redis.down = true;

      const reload = await http()
        .post('/admin/configs/reload')
        .set('x-admin-api-key', ADMIN_KEY);

      expect(reload.body).toMatchObject({
        data: { ok: true, changedKeys: ['LOG_LEVEL'], cachePropagated: false },
      });
    });
  });

  describe('encrypted secrets', () => {
    const cipher = ConfigCipher.fromKey(ENCRYPTION_KEY);
    const put = (key: string, body: object) =>
      http()
        .put(`/admin/configs/${key}`)
        .set('x-admin-api-key', ADMIN_KEY)
        .send(body);

    it('encrypts a plaintext secret on PUT and applies it after reload', async () => {
      await start({ INTERNAL_API_KEY: ADMIN_KEY }, ENCRYPTION_KEY);

      // 비밀값은 INTERNAL_API_KEY 뿐이므로 같은 관리자 키를 다시 넣는다 (인증이 바뀌지 않도록)
      const res = await put('INTERNAL_API_KEY', { value: ADMIN_KEY });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        data: {
          key: 'INTERNAL_API_KEY',
          rdbValue: '********',
          encrypted: true,
          pendingReload: true,
        },
      });
      expect(JSON.stringify(res.body)).not.toContain(ADMIN_KEY);

      // RDB 에는 ENC 로 저장
      const stored = repository.rows.get('INTERNAL_API_KEY')?.value ?? '';
      expect(stored).toMatch(/^ENC\(v1:/);
      expect(cipher.decrypt(stored)).toBe(ADMIN_KEY);

      await http()
        .post('/admin/configs/reload')
        .set('x-admin-api-key', ADMIN_KEY);

      // Redis 캐시에도 ENC 그대로 (평문 없음)
      const cache = [...redis.store.values()].join('');
      expect(cache).toContain(stored);
      expect(cache).not.toContain(ADMIN_KEY);

      const list = await http()
        .get('/admin/configs')
        .set('x-admin-api-key', ADMIN_KEY);
      expect(findItem(list.body, 'INTERNAL_API_KEY')).toMatchObject({
        rdbValue: '********',
        appliedValue: '********',
        encrypted: true,
        pendingReload: false,
      });
    });

    it('stores a valid ENC(...) as is and rejects one this server cannot decrypt', async () => {
      await start({ INTERNAL_API_KEY: ADMIN_KEY }, ENCRYPTION_KEY);

      const otherKey = ConfigCipher.fromKey(ConfigCipher.generateKey());
      const bad = await put('INTERNAL_API_KEY', {
        value: otherKey.encrypt('x'),
      });
      expect(bad.status).toBe(400);
      expect(JSON.stringify(bad.body)).toContain('decryption failed');
      // 거부되면 기존 값 유지
      expect(repository.rows.get('INTERNAL_API_KEY')?.value).toBe(ADMIN_KEY);

      const enc = cipher.encrypt(ADMIN_KEY);
      expect((await put('INTERNAL_API_KEY', { value: enc })).status).toBe(
        200,
      );
      expect(repository.rows.get('INTERNAL_API_KEY')?.value).toBe(enc);
    });

    it('rejects ENC(...) on non-secret keys', async () => {
      await start({ INTERNAL_API_KEY: ADMIN_KEY }, ENCRYPTION_KEY);

      const res = await put('LOG_LEVEL', { value: cipher.encrypt('debug') });
      expect(res.status).toBe(400);
      expect(JSON.stringify(res.body)).toContain(
        'only allowed for secret keys',
      );
    });

    it('rejects secret PUT when CONFIG_ENCRYPTION_KEY is not set', async () => {
      await start({ INTERNAL_API_KEY: ADMIN_KEY });

      const res = await put('INTERNAL_API_KEY', { value: ADMIN_KEY });
      expect(res.status).toBe(400);
      expect(JSON.stringify(res.body)).toContain(
        'CONFIG_ENCRYPTION_KEY is not set',
      );
      // 비밀값이 아닌 키는 그대로 동작
      expect((await put('LOG_LEVEL', { value: 'debug' })).status).toBe(200);
    });

    it('accepts the admin key stored as ENC(...)', async () => {
      await start(
        { INTERNAL_API_KEY: cipher.encrypt(ADMIN_KEY) },
        ENCRYPTION_KEY,
      );

      const res = await http()
        .get('/admin/configs')
        .set('x-admin-api-key', ADMIN_KEY);
      expect(res.status).toBe(200);
      expect(findItem(res.body, 'INTERNAL_API_KEY')).toMatchObject({
        encrypted: true,
        appliedValue: '********',
      });
    });

    it('rejects a reload when an ENC secret in RDB cannot be decrypted', async () => {
      await start({ INTERNAL_API_KEY: ADMIN_KEY }, ENCRYPTION_KEY);
      const otherKey = ConfigCipher.fromKey(ConfigCipher.generateKey());
      // SQL 로 다른 키의 ENC 를 넣은 상황
      repository.seed({ INTERNAL_API_KEY: otherKey.encrypt(ADMIN_KEY) });

      const reload = await http()
        .post('/admin/configs/reload')
        .set('x-admin-api-key', ADMIN_KEY);
      expect(reload.body).toMatchObject({
        data: {
          ok: false,
          errors: [{ key: 'INTERNAL_API_KEY', value: '********' }],
        },
      });
    });
  });

  describe('shared app_configs (tx-manager rows)', () => {
    const TX = AppConfigServiceName.TX_MANAGER;

    it('ignores tx-manager rows with the same keys when loading and listing', async () => {
      // wallet 기동 후 같은 테이블에 tx-manager 행이 추가된 상황
      await start({
        INTERNAL_API_KEY: ADMIN_KEY,
        PORT: '4000',
        LOG_LEVEL: 'info',
      });
      repository.seed(
        { PORT: '9999', LOG_LEVEL: 'debug', TX_ONLY_KEY: 'x' },
        TX,
      );

      // 재로딩해도 tx-manager 값은 반영되지 않음 (변경 없음, 오류 없음)
      const reload = await http()
        .post('/admin/configs/reload')
        .set('x-admin-api-key', ADMIN_KEY);
      expect(reload.body).toMatchObject({
        data: { ok: true, changedKeys: [], ignoredKeys: [] },
      });

      const res = await http()
        .get('/admin/configs')
        .set('x-admin-api-key', ADMIN_KEY);
      expect(findItem(res.body, 'PORT')).toMatchObject({
        rdbValue: '4000',
        appliedValue: 4000,
        pendingReload: false,
      });
      expect(findItem(res.body, 'LOG_LEVEL')).toMatchObject({
        rdbValue: 'info',
        appliedValue: 'info',
      });
      // tx-manager 전용 키는 목록에 나오지 않음
      expect(findItem(res.body, 'TX_ONLY_KEY')).toBeUndefined();
    });

    it('PUT updates only the wallet row, never the tx-manager row with the same key', async () => {
      await start({ INTERNAL_API_KEY: ADMIN_KEY, LOG_LEVEL: 'info' });
      repository.seed({ LOG_LEVEL: 'warn', LOG_DIR: 'tx-logs' }, TX);
      const put = (key: string, value: string) =>
        http()
          .put(`/admin/configs/${key}`)
          .set('x-admin-api-key', ADMIN_KEY)
          .send({ value });

      // 기존 wallet 행 수정
      expect((await put('LOG_LEVEL', 'debug')).status).toBe(200);
      expect(
        repository.rowOf(AppConfigServiceName.WALLET, 'LOG_LEVEL')?.value,
      ).toBe('debug');
      expect(repository.rowOf(TX, 'LOG_LEVEL')?.value).toBe('warn');

      // wallet 에 없고 tx-manager 에만 있는 키 → wallet 행을 새로 만듦
      expect((await put('LOG_DIR', 'wallet-logs')).status).toBe(200);
      expect(
        repository.rowOf(AppConfigServiceName.WALLET, 'LOG_DIR')?.value,
      ).toBe('wallet-logs');
      expect(repository.rowOf(TX, 'LOG_DIR')?.value).toBe('tx-logs');
    });
  });
});
