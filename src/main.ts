import './comm/logger/tracing'; // 반드시 첫 줄 (OpenTelemetry 계측)
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import {
  AppLogger,
  closeLogger,
  getLoggerConfig,
  initLogger,
  NestLoggerAdapter,
} from './comm/logger';

const logger = new AppLogger('Bootstrap');

process.on('unhandledRejection', (reason) => {
  logger.error('Unhandled promise rejection', reason);
});
process.on('uncaughtException', (err) => {
  logger.error('Uncaught exception', err);
  void closeLogger().finally(() => process.exit(1));
});

async function bootstrap(): Promise<void> {
  initLogger();
  const config = getLoggerConfig();

  const app = await NestFactory.create(AppModule, {
    logger: new NestLoggerAdapter(), // Nest Framework Log
  });
  app.enableShutdownHooks();

  const port = Number(process.env.PORT ?? 3000);
  await app.listen(port);

  logger.info('Application started', {
    port,
    nodeEnv: config.nodeEnv,
    logLevel: config.level,
    logDir: config.dir,
  });
}

bootstrap().catch((err: unknown) => {
  logger.error('Application failed to start', err);
  void closeLogger().finally(() => process.exit(1));
});
