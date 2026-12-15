import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';

import { AppConfigModule } from './common/app-config/app-config.module';
import { ConfigCipher } from './common/crypto/config-cipher';
import { CryptoModule } from './common/crypto/crypto.module';
import { LoggerModule } from './common/logger/logger.module';
import { RedisModule } from './common/redis/redis.module';
import { parseDbUrl } from './config/connection-url.util';
import { resolveSecretEnv } from './config/secret-env.util';
import { DemoModule } from './demo/demo.module';

@Module({
  imports: [
    // .env: DB_URL, REDIS_URL, CONFIG_ENCRYPTION_KEY (나머지 설정은 app_configs)
    ConfigModule.forRoot({ isGlobal: true }),
    CryptoModule,
    TypeOrmModule.forRootAsync({
      inject: [ConfigService, ConfigCipher],
      useFactory: (config: ConfigService, cipher: ConfigCipher) => {
        const { value } = resolveSecretEnv(
          'DB_URL',
          config.getOrThrow<string>('DB_URL'),
          cipher,
          ['postgres', 'postgresql'],
        );
        const { url, synchronize } = parseDbUrl(value);
        return { type: 'postgres', url, synchronize, autoLoadEntities: true };
      },
    }),
    RedisModule,
    AppConfigModule,
    LoggerModule,
    DemoModule,
  ],
})
export class AppModule {}
