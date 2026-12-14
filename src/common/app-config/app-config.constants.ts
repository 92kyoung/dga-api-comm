/**
 * 설정 캐시용 Redis 키/채널
 *
 * REDIS_KEY_PREFIX 는 app_configs 안에 있는 설정이라, 설정을 읽기 전에는 알 수 없습니다.
 * 그래서 설정 캐시는 고정 접두사(wallet:config:)를 사용합니다.
 */
export const CONFIG_SNAPSHOT_REDIS_KEY = 'wallet:config:snapshot';

/** 설정 변경 전파용 Pub/Sub 채널 (10단계에서 사용) */
export const CONFIG_RELOAD_CHANNEL = 'wallet:config:reload';

/**
 * app_configs 를 함께 쓰는 서비스 구분 (DB enum app_configs_service_enum 과 값이 같아야 함)
 * - 값을 추가할 때는 DB 에 먼저 ALTER TYPE ... ADD VALUE 를 실행합니다.
 * - 이미 쓰고 있는 값은 바꾸거나 지우지 않습니다. (PostgreSQL enum 은 값 삭제가 사실상 불가)
 */
export enum AppConfigServiceName {
  WALLET = 'wallet',
  TX_MANAGER = 'tx-manager',
}

/** 이 서비스(wallet)가 읽고 쓰는 app_configs 행의 service 값 */
export const APP_CONFIG_SERVICE = AppConfigServiceName.WALLET;
