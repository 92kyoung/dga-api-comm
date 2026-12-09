import {
  Global,
  Inject,
  Injectable,
  Module,
  OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';
import { ConfigCipher } from '../crypto/config-cipher';
import { resolveSecretEnv } from '../../config/secret-env.util';
import { REDIS_CLIENT, REDIS_SUBSCRIBER } from './redis.constants';
import { createRedisClient } from './redis.factory';

/** REDIS_URL (평문 또는 ENC(...)) 로 연결을 만듭니다. */
const connect = (config: ConfigService, cipher: ConfigCipher, name: string) => {
  const { value, encrypted } = resolveSecretEnv(
    'REDIS_URL',
    config.getOrThrow<string>('REDIS_URL'),
    cipher,
    ['redis', 'rediss'],
  );
  return createRedisClient(value, name, { encrypted });
};

@Injectable()
class RedisShutdown implements OnApplicationShutdown {
  constructor(
    @Inject(REDIS_CLIENT) private readonly client: Redis,
    @Inject(REDIS_SUBSCRIBER) private readonly subscriber: Redis,
  ) {}

  onApplicationShutdown(): void {
    this.client.disconnect();
    this.subscriber.disconnect();
  }
}

/**
 * [RedisModule] 공용 Redis 연결 (REDIS_URL)
 *
 * - REDIS_CLIENT: 매핑 캐시, 설정 캐시, PUBLISH 등 일반 명령용
 * - REDIS_SUBSCRIBER: 설정 변경 전파 구독 전용 (구독 모드 연결은 일반 명령을 못 쓰므로 분리)
 * - REDIS_URL 이 ENC(...) 면 CryptoModule 의 ConfigCipher 로 복호화해서 접속합니다.
 */
@Global()
@Module({
  providers: [
    {
      provide: REDIS_CLIENT,
      inject: [ConfigService, ConfigCipher],
      useFactory: (config: ConfigService, cipher: ConfigCipher) =>
        connect(config, cipher, 'client'),
    },
    {
      provide: REDIS_SUBSCRIBER,
      inject: [ConfigService, ConfigCipher],
      useFactory: (config: ConfigService, cipher: ConfigCipher) =>
        connect(config, cipher, 'subscriber'),
    },
    RedisShutdown,
  ],
  exports: [REDIS_CLIENT, REDIS_SUBSCRIBER],
})
export class RedisModule {}
