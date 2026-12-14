/**
 * AppModule 에 import 하면 HttpLogMiddleware, HttpExceptionFilter,
 * app_configs 로그·OTel 설정(LOG_LEVEL, LOG_DIR, OTEL_*)이 적용된다
 */
import { HttpModule } from '@nestjs/axios';
import {
  Global,
  type MiddlewareConsumer,
  Module,
  type NestModule,
  type OnModuleInit,
  Optional,
  RequestMethod,
} from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { AppConfigService } from '../app-config/app-config.service';
import { HttpLogMiddleware } from './http-log.middleware';
import {
  AppLogger,
  getLoggerConfig,
  setLogDir,
  setLogLevel,
  toLogLevel,
} from './logger';
import { OTLP_DEFAULT_ENDPOINT, setOtlpExport } from './otel-trace';
import { HttpExceptionFilter } from '../filters/http-exception.filter';
import {
  ConfigEffect,
  hasConfigEffect,
} from '../app-config/config.definitions';

/**
 * 로그 설정은 app_configs 를 따른다 (환경변수는 읽지 않음)
 * - AppConfigModule 이 없으면 기본값(logs/, info)으로 동작한다.
 * - 기동 시: LOG_DIR, LOG_LEVEL, OTEL_* 적용. 그 전에 남긴 로그는 기본값(logs/, info)으로 기록되고 Span·메트릭은 전송되지 않는다.
 * - 재로딩 시: LOG_LEVEL, OTEL_* 는 즉시 반영. LOG_DIR 은 재기동해야 반영된다.
 */
@Global()
@Module({
  imports: [HttpModule.register({ timeout: 10_000 })],
  providers: [{ provide: APP_FILTER, useClass: HttpExceptionFilter }],
  exports: [HttpModule],
})
export class LoggerModule implements NestModule, OnModuleInit {
  private readonly logger = new AppLogger(LoggerModule.name);

  constructor(@Optional() private readonly appConfig?: AppConfigService) { }

  onModuleInit(): void {
    if (!this.appConfig) {
      this.logger.warn("AppConfigService not found, using default log settings", {
        level: getLoggerConfig().level,
        dir: getLoggerConfig().dir,
      });
      return;
    }
    const dir = this.appConfig.get<string>('LOG_DIR');
    if (dir && setLogDir(dir)) {
      this.logger.info('Log directory changed', { dir: getLoggerConfig().dir });
    }

    this.applyLogLevel();
    this.applyOtel();

    // 로거 레벨·OpenTelemetry 설정이 바뀌면 새 값으로 다시 적용합니다.
    this.appConfig.onChange((changedKeys) => {
      if (hasConfigEffect(changedKeys, ConfigEffect.LOG_LEVEL)) {
        this.applyLogLevel();
      }
      if (hasConfigEffect(changedKeys, ConfigEffect.OTEL)) {
        this.applyOtel(changedKeys);
      }
    });
  }

  /**
   * OpenTelemetry 설정(effect = OTEL)을 적용합니다.
   * - OTEL_EXPORTER_OTLP_ENDPOINT: Collector 주소. 비어 있으면 OTel 기본값
   * - OTEL_TRACES_EXPORTER / OTEL_METRICS_EXPORTER / OTEL_LOGS_EXPORTER: 신호별 전송 여부 (otlp | none)
   */
  private applyOtel(reasonKeys: readonly string[] = []): void {
    const get = (key: string) => this.appConfig?.get<string>(key);
    const endpoint = get('OTEL_EXPORTER_OTLP_ENDPOINT');
    const exporters = {
      traces: get('OTEL_TRACES_EXPORTER'),
      metrics: get('OTEL_METRICS_EXPORTER'),
      logs: get('OTEL_LOGS_EXPORTER'),
    };
    this.logger.info('OpenTelemetry config changed', {
      changed: reasonKeys,
      export_endpoint: endpoint || OTLP_DEFAULT_ENDPOINT,
      exporters,
    });
    setOtlpExport({
      endpoint,
      traces: exporters.traces === 'otlp',
      metrics: exporters.metrics === 'otlp',
      logs: exporters.logs === 'otlp',
    });
  }

  private applyLogLevel(): void {
    const previous = getLoggerConfig().level;
    const next = toLogLevel(this.appConfig?.get<string>('LOG_LEVEL'));
    if (setLogLevel(next)) {
      this.logger.info('Log level changed', { previous, next });
    }
  }

  configure(consumer: MiddlewareConsumer): void {
    consumer
      .apply(HttpLogMiddleware)
      .forRoutes({ path: '{*splat}', method: RequestMethod.ALL });
  }
}
