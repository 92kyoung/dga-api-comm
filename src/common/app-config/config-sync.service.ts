import {
  Inject,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import Redis from 'ioredis';
import { REDIS_CLIENT, REDIS_SUBSCRIBER } from '../redis/redis.constants';
import { AppConfigService } from './app-config.service';
import { CONFIG_RELOAD_CHANNEL } from './app-config.constants';
import { ConfigReloadResult } from './config-reload.result';

/** 설정 변경 알림 메시지 (Pub/Sub) */
interface ConfigReloadMessage {
  version: number;
  /** 보낸 인스턴스 식별자. 자기가 보낸 메시지는 무시합니다. */
  origin: string;
}

/**
 * [ConfigSyncService] 인스턴스(Pod) 간 설정 동기화
 *
 * - 재로딩 트리거: AppConfigService.reload() 후 Redis Pub/Sub 으로 새 버전을 알립니다.
 * - 알림 수신: 다른 인스턴스가 보낸 알림이면 Redis 캐시를 읽어 내 스냅샷을 맞춥니다.
 * - Redis 재연결: 끊긴 동안 놓친 변경이 있는지 캐시 버전을 비교해 따라잡습니다.
 *   (반대로 내가 끊긴 동안 재로딩했다면 내 스냅샷을 캐시에 쓰고 다른 인스턴스에 알립니다)
 *
 * Pub/Sub 메시지는 저장되지 않으므로, 메시지에는 버전만 담고 실제 값은 항상 Redis 캐시에서 읽습니다.
 */
@Injectable()
export class ConfigSyncService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ConfigSyncService.name);
  /** 이 인스턴스의 식별자 (프로세스마다 새로 생성) */
  readonly instanceId = randomUUID();

  private readonly onMessage = (channel: string, message: string) => {
    if (channel === CONFIG_RELOAD_CHANNEL) {
      void this.handleMessage(message);
    }
  };
  private readonly onSubscriberReady = () => {
    void this.subscribe();
  };
  private readonly onClientReady = () => {
    void this.catchUp();
  };

  constructor(
    private readonly appConfig: AppConfigService,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    @Inject(REDIS_SUBSCRIBER) private readonly subscriber: Redis,
  ) {}

  onModuleInit(): void {
    this.subscriber.on('message', this.onMessage);
    // 'ready' 는 최초 연결과 재연결 때마다 발생합니다.
    this.subscriber.on('ready', this.onSubscriberReady);
    this.redis.on('ready', this.onClientReady);

    // 기동 시점에 이미 연결돼 있으면 바로 구독합니다. (설정은 방금 로드했으므로 따라잡기는 생략)
    if (this.subscriber.status === 'ready') {
      void this.subscribe();
    }
  }

  onModuleDestroy(): void {
    this.subscriber.off('message', this.onMessage);
    this.subscriber.off('ready', this.onSubscriberReady);
    this.redis.off('ready', this.onClientReady);
  }

  /**
   * 재로딩 트리거 (어드민 API 에서 호출)
   * RDB 재조회 → 검증 → Redis 갱신 → 이 인스턴스 반영 → 다른 인스턴스에 전파
   * Redis 장애 시에는 이 인스턴스에만 반영하고 cachePropagated=false 를 돌려줍니다.
   */
  async reload(): Promise<ConfigReloadResult> {
    const result = await this.appConfig.reload();
    if (!result.ok || !result.cachePropagated) {
      return result;
    }
    const published = await this.publish(result.version);
    return { ...result, cachePropagated: published };
  }

  private async subscribe(): Promise<void> {
    try {
      await this.subscriber.subscribe(CONFIG_RELOAD_CHANNEL);
      this.logger.log(
        `Subscribed to ${CONFIG_RELOAD_CHANNEL} (instance=${this.instanceId})`,
      );
    } catch (err) {
      this.logger.warn(
        `Failed to subscribe to ${CONFIG_RELOAD_CHANNEL}: ${(err as Error)?.message ?? err}`,
      );
    }
  }

  private async publish(version: number): Promise<boolean> {
    const message: ConfigReloadMessage = { version, origin: this.instanceId };
    try {
      const receivers = await this.redis.publish(
        CONFIG_RELOAD_CHANNEL,
        JSON.stringify(message),
      );
      this.logger.log(
        `Published config version ${version} to ${receivers} subscriber(s)`,
      );
      return true;
    } catch (err) {
      this.logger.warn(
        `Failed to publish config change (applied to this instance only): ${(err as Error)?.message ?? err}`,
      );
      return false;
    }
  }

  private async handleMessage(raw: string): Promise<void> {
    let message: ConfigReloadMessage;
    try {
      message = JSON.parse(raw) as ConfigReloadMessage;
    } catch {
      this.logger.warn(`Ignored malformed config message: ${raw}`);
      return;
    }
    if (message.origin === this.instanceId) {
      return;
    }
    if (message.version === this.appConfig.getVersion()) {
      return;
    }

    const outcome = await this.appConfig.syncWithCache();
    if (outcome === 'pushed') {
      // 알림보다 내 버전이 더 최신 (내가 Redis 장애 중 재로딩함) → 다른 인스턴스도 따라오게 알림
      await this.publish(this.appConfig.getVersion());
    }
  }

  /** Redis 재연결 시 놓친 변경 따라잡기 */
  private async catchUp(): Promise<void> {
    const outcome = await this.appConfig.syncWithCache();
    if (outcome === 'pushed') {
      await this.publish(this.appConfig.getVersion());
    }
  }
}
