import { Module } from '@nestjs/common';

import { DemoModule } from './demo/demo.module';
import { LoggerModule } from './common/logger/logger.module';

@Module({
  imports: [LoggerModule, DemoModule],
})
export class AppModule { }
