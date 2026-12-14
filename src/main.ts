import './common/logger/otel-trace'; // 반드시 첫 줄 (OpenTelemetry 계측)
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import {
  AppLogger,
  closeLogger,
  NestLoggerAdapter,
  setupLogger,
} from './common/logger/logger';
import { LOG_POLICY } from './config/log-policy.config';
import { NestExpressApplication } from '@nestjs/platform-express';

const logger = new AppLogger('Bootstrap');

async function bootstrap(): Promise<void> {
  // 1. 공통 로거 준비 (서비스 로그 정책 적용. LOG_LEVEL/LOG_DIR 은 app_configs 로드 후 LoggerModule 이 적용)
  setupLogger({ policy: LOG_POLICY });

  // 2. NestJS 애플리케이션 생성. Nest 내부 로그도 공통 Schema 로 기록
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    logger: new NestLoggerAdapter(),
  })

  app.enableShutdownHooks();

  const port = Number(process.env.PORT ?? 3000);
  await app.listen(port);
  logger.info('Application started', { port });
}


bootstrap().catch((err: unknown) => {
  logger.error('Bootstrap failed', err);
  void closeLogger().finally(() => process.exit(1));
});

