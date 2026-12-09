/**
 * 설정 캐시용 Redis 키/채널
 *
 * REDIS_KEY_PREFIX 는 app_configs 안에 있는 설정이라, 설정을 읽기 전에는 알 수 없습니다.
 * 그래서 설정 캐시는 고정 접두사(wallet:config:)를 사용합니다.
 */
export const CONFIG_SNAPSHOT_REDIS_KEY = 'wallet:config:snapshot';

/** 설정 변경 전파용 Pub/Sub 채널 (10단계에서 사용) */
export const CONFIG_RELOAD_CHANNEL = 'wallet:config:reload';
