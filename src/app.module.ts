import { Module } from '@nestjs/common';
import { LoggerModule } from './utils/logger';
import { DemoModule } from './demo/demo.module';

@Module({
  imports: [LoggerModule, DemoModule],
})
export class AppModule {}
