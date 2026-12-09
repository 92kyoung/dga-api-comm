import { Global, Module } from '@nestjs/common';
import { TypeOrmModule, getRepositoryToken } from '@nestjs/typeorm';
import Redis from 'ioredis';
import { Repository } from 'typeorm';
import { ConfigCipher } from '../crypto/config-cipher';
import { REDIS_CLIENT } from '../redis/redis.constants';
import { AppConfigService } from './app-config.service';
import { ConfigSyncService } from './config-sync.service';
import { AppConfig } from './entities/app-config.entity';
import { AdminApiKeyGuard } from './admin/admin-api-key.guard';
import { AppConfigAdminController } from './admin/app-config-admin.controller';
import { AppConfigAdminService } from './admin/app-config-admin.service';

/**
 * [AppConfigModule] app_configs 기반 런타임 설정
 *
 * async factory 로 load() 를 끝낸 뒤 AppConfigService 를 제공하므로,
 * 이 서비스를 주입받는 모든 provider 는 설정이 이미 로드된 상태에서 생성됩니다.
 * RedisModule(@Global) 이 먼저 AppModule 에 등록되어 있어야 합니다. (5단계)
 *
 * ConfigSyncService 는 재로딩 결과를 다른 인스턴스에 전파하고, Redis 재연결 시 놓친 변경을 따라잡습니다.
 * AppConfigAdminController 는 설정 조회/수정/재로딩 어드민 API 입니다. (/admin/configs)
 * ConfigCipher(CryptoModule, @Global) 로 비밀값 ENC(...) 를 복호화/암호화합니다.
 */
@Global()
@Module({
  imports: [TypeOrmModule.forFeature([AppConfig])],
  controllers: [AppConfigAdminController],
  providers: [
    {
      provide: AppConfigService,
      inject: [getRepositoryToken(AppConfig), REDIS_CLIENT, ConfigCipher],
      useFactory: async (
        repository: Repository<AppConfig>,
        redis: Redis,
        cipher: ConfigCipher,
      ) => {
        const service = new AppConfigService(repository, redis, cipher);
        await service.load();
        return service;
      },
    },
    ConfigSyncService,
    AppConfigAdminService,
    AdminApiKeyGuard,
  ],
  exports: [AppConfigService, ConfigSyncService],
})
export class AppConfigModule {}
