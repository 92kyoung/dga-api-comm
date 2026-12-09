import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CONFIG_ENCRYPTION_KEY_ENV, ConfigCipher } from './config-cipher';

/**
 * [CryptoModule] 설정값 암호화기(ConfigCipher) 제공
 *
 * 마스터 키는 환경변수 CONFIG_ENCRYPTION_KEY 에서 읽습니다. (없으면 비활성: 평문만 사용)
 * .env 의 DB_URL / REDIS_URL 복호화와 app_configs 비밀값 복호화에 같은 인스턴스를 씁니다.
 */
@Global()
@Module({
  providers: [
    {
      provide: ConfigCipher,
      inject: [ConfigService],
      useFactory: (config: ConfigService) =>
        ConfigCipher.fromKey(config.get<string>(CONFIG_ENCRYPTION_KEY_ENV)),
    },
  ],
  exports: [ConfigCipher],
})
export class CryptoModule {}
