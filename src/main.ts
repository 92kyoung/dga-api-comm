import './comm/logger/trace'; // 반드시 첫 줄 (OpenTelemetry 계측)
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import {
  AppLogger,
  closeLogger,
  NestLoggerAdapter,
  setupLogger,
} from './comm/logger';

setupLogger();
const logger = new AppLogger('Bootstrap');

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule, {
    logger: new NestLoggerAdapter(), // Nest Framework Log
  });
  app.enableShutdownHooks();

  const port = Number(process.env.PORT ?? 3000);
  await app.listen(port);
  logger.info('Application started', { port });
}

bootstrap().catch((err: unknown) => {
  logger.error('Application failed to start', err);
  void closeLogger().finally(() => process.exit(1));
});
