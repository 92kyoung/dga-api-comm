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
import { AppConfigService } from '../app-config.service';
import { ConfigSyncService } from '../config-sync.service';
import { AppConfig } from '../entities/app-config.entity';
import { AdminApiKeyGuard } from './admin-api-key.guard';
import { AppConfigAdminController } from './app-config-admin.controller';
import { AppConfigAdminService } from './app-config-admin.service';

const ADMIN_KEY = 'admin-secret';
const ENCRYPTION_KEY = ConfigCipher.generateKey();

/** 메모리 app_configs */
class FakeRepository {
  rows = new Map<string, AppConfig>();

  seed(values: Record<string, string | null>): void {
    for (const [key, value] of Object.entries(values)) {
      this.rows.set(key, this.create({ key, value }));
    }
  }
  find(): Promise<AppConfig[]> {
    return Promise.resolve([...this.rows.values()].map((r) => ({ ...r })));
  }
  findOneBy({ key }: { key: string }): Promise<AppConfig | null> {
    const row = this.rows.get(key);
    return Promise.resolve(row ? { ...row } : null);
  }
  create(partial: Partial<AppConfig>): AppConfig {
    const now = new Date();
    return {
      key: partial.key ?? '',
      value: partial.value ?? null,
      description: partial.description ?? null,
      createdAt: now,
      updatedAt: now,
    };
  }
  save(entity: AppConfig): Promise<AppConfig> {
    const saved = { ...entity, updatedAt: new Date() };
    this.rows.set(entity.key, saved);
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
        MPC_API_KEY: 'real-mpc-key',
        LOG_LEVEL: 'warn',
        UNKNOWN_KEY: 'x',
      });

      const res = await http()
        .get('/admin/configs')
        .set('x-admin-api-key', ADMIN_KEY);

      expect(res.status).toBe(200);
      const text = JSON.stringify(res.body);
      expect(text).not.toContain('real-mpc-key');
      expect(text).not.toContain(ADMIN_KEY);
      expect(findItem(res.body, 'MPC_API_KEY')).toMatchObject({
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
      await start({ INTERNAL_API_KEY: ADMIN_KEY, HTTP_TIMEOUT_MS: '30000' });
      // RDB 를 직접 잘못 수정한 상황
      repository.seed({ HTTP_TIMEOUT_MS: 'abc' });

      const reload = await http()
        .post('/admin/configs/reload')
        .set('x-admin-api-key', ADMIN_KEY);

      expect(reload.status).toBe(200);
      expect(reload.body).toMatchObject({
        data: {
          ok: false,
          errors: [{ key: 'HTTP_TIMEOUT_MS', value: 'abc' }],
        },
      });

      const res = await http()
        .get('/admin/configs')
        .set('x-admin-api-key', ADMIN_KEY);
      expect(findItem(res.body, 'HTTP_TIMEOUT_MS')).toMatchObject({
        rdbValue: 'abc',
        appliedValue: 30000,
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

      const res = await put('MPC_API_KEY', { value: 'new-mpc-key' });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        data: {
          key: 'MPC_API_KEY',
          rdbValue: '********',
          encrypted: true,
          pendingReload: true,
        },
      });
      expect(JSON.stringify(res.body)).not.toContain('new-mpc-key');

      // RDB 에는 ENC 로 저장
      const stored = repository.rows.get('MPC_API_KEY')?.value ?? '';
      expect(stored).toMatch(/^ENC\(v1:/);
      expect(cipher.decrypt(stored)).toBe('new-mpc-key');

      await http()
        .post('/admin/configs/reload')
        .set('x-admin-api-key', ADMIN_KEY);

      // Redis 캐시에도 ENC 그대로 (평문 없음)
      const cache = [...redis.store.values()].join('');
      expect(cache).toContain(stored);
      expect(cache).not.toContain('new-mpc-key');

      const list = await http()
        .get('/admin/configs')
        .set('x-admin-api-key', ADMIN_KEY);
      expect(findItem(list.body, 'MPC_API_KEY')).toMatchObject({
        rdbValue: '********',
        appliedValue: '********',
        encrypted: true,
        pendingReload: false,
      });
    });

    it('stores a valid ENC(...) as is and rejects one this server cannot decrypt', async () => {
      await start({ INTERNAL_API_KEY: ADMIN_KEY }, ENCRYPTION_KEY);

      const enc = cipher.encrypt('hsm-key');
      expect((await put('SINGLE_HSM_API_KEY', { value: enc })).status).toBe(
        200,
      );
      expect(repository.rows.get('SINGLE_HSM_API_KEY')?.value).toBe(enc);

      const otherKey = ConfigCipher.fromKey(ConfigCipher.generateKey());
      const bad = await put('MPC_API_KEY', {
        value: otherKey.encrypt('x'),
      });
      expect(bad.status).toBe(400);
      expect(JSON.stringify(bad.body)).toContain('decryption failed');
      expect(repository.rows.has('MPC_API_KEY')).toBe(false);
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

      const res = await put('MPC_API_KEY', { value: 'plain' });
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
      repository.seed({ MPC_API_KEY: otherKey.encrypt('x') });

      const reload = await http()
        .post('/admin/configs/reload')
        .set('x-admin-api-key', ADMIN_KEY);
      expect(reload.body).toMatchObject({
        data: {
          ok: false,
          errors: [{ key: 'MPC_API_KEY', value: '********' }],
        },
      });
    });
  });
});
