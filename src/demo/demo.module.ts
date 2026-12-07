import { Module } from '@nestjs/common';
import { DemoLoggerController } from './logger/demo-logger.controller';
import { DemoLoggerService } from './logger/demo-logger.service';

@Module({
  controllers: [DemoLoggerController],
  providers: [DemoLoggerService],
})
export class DemoModule {}
