/**
 * app_configs 설정 키 정의
 *
 * - 키별 타입, 기본값, 비밀 여부, 변경 시 반영 방식(effect)을 한곳에서 관리합니다.
 * - 기본값은 기존 .env 검증 스키마(env.validation.ts)의 기본값을 그대로 따릅니다.
 * - default 가 없는 키는 빈 값이면 "미설정"으로 남습니다. (예: INTERNAL_API_KEY)
 */

export type ConfigValueType = 'number' | 'url' | 'enum' | 'boolean' | 'string';

export type ConfigValue = string | number | boolean;

/** 비밀값(secret: true)을 응답·로그에 표시할 때 쓰는 마스크 */
export const SECRET_MASK = '********';

/** 값이 바뀌었을 때 필요한 후속 처리 */
export enum ConfigEffect {
  /** 다음 호출부터 새 값을 읽으므로 별도 처리 없음 */
  NONE = 'NONE',
  /** 재기동해야 반영됨 → 재로딩 응답의 restartRequiredKeys 에 표시 */
  RESTART_REQUIRED = 'RESTART_REQUIRED',
  /** Winston 로거 레벨 즉시 변경 */
  LOG_LEVEL = 'LOG_LEVEL',
  /** OpenTelemetry 전송 대상·내부 로그 레벨 즉시 변경 */
  OTEL = 'OTEL',
}

export interface ConfigKeyDefinition {
  type: ConfigValueType;
  /** 빈 값/미등록일 때 적용할 기본값. 없으면 미설정으로 남김 */
  default?: ConfigValue;
  /** type === 'enum' 일 때 허용값 */
  allowed?: readonly string[];
  /** type === 'number' 일 때 범위 (정수만 허용) */
  min?: number;
  max?: number;
  /**
   * 비밀값: 어드민 조회·오류·로그에서 마스킹하고, app_configs 에 ENC(...) 로 저장할 수 있음
   * (재로딩 시 CONFIG_ENCRYPTION_KEY 로 메모리에서만 복호화)
   */
  secret?: boolean;
  effect: ConfigEffect;
}

export const LOG_LEVELS = [
  'error',
  'warn',
  'info',
  'http',
  'verbose',
  'debug',
  'silly',
] as const;

/** OTel 신호별 전송 방식. otlp = 전송, none = 전송 안 함 */
export const OTEL_EXPORTERS = ['otlp', 'none'] as const;

/** WEB3SIGNER_URL_<chainId> (숫자 chainId) 패턴 키 */
export const WEB3SIGNER_CHAIN_URL_PATTERN = /^WEB3SIGNER_URL_\d+$/;

const WEB3SIGNER_CHAIN_URL_DEFINITION: ConfigKeyDefinition = {
  type: 'url',
  effect: ConfigEffect.NONE,
};

export const CONFIG_DEFINITIONS: Readonly<Record<string, ConfigKeyDefinition>> =
  {
    // Server
    PORT: {
      type: 'number',
      default: 4000,
      min: 1,
      max: 65535,
      effect: ConfigEffect.RESTART_REQUIRED,
    },
    GLOBAL_PREFIX: {
      type: 'string',
      default: 'v3/dga-comm',
      effect: ConfigEffect.RESTART_REQUIRED,
    },
    LOG_LEVEL: {
      type: 'enum',
      allowed: LOG_LEVELS,
      default: 'info',
      effect: ConfigEffect.LOG_LEVEL,
    },
    LOG_DIR: {
      type: 'string',
      default: 'logs',
      effect: ConfigEffect.RESTART_REQUIRED,
    },

    // Redis (접속 정보는 .env 의 REDIS_*, 여기서는 키 접두사만)
    REDIS_KEY_PREFIX: {
      type: 'string',
      default: 'dga_comm:',
      effect: ConfigEffect.RESTART_REQUIRED,
    },

    // Sub-Signer Endpoints
    WEB3SIGNER_URL: { type: 'url', effect: ConfigEffect.NONE },
    WEB3SIGNER_URL_ETH: { type: 'url', effect: ConfigEffect.NONE },
    WEB3SIGNER_URL_POLYGON: { type: 'url', effect: ConfigEffect.NONE },
   
    // Security (기본값 없음: 미등록 시 어드민 API 503)
    INTERNAL_API_KEY: {
      type: 'string',
      secret: true,
      effect: ConfigEffect.NONE,
    },

    // OTel Collector 주소 (OTLP gRPC. 예: http://otel-collector:4317). 비어 있으면 OTel 기본값 (http://localhost:4317)
    OTEL_EXPORTER_OTLP_ENDPOINT: { type: 'url', effect: ConfigEffect.OTEL },
    // 신호별 전송 여부 (otlp | none)
    OTEL_TRACES_EXPORTER: {
      type: 'enum',
      allowed: OTEL_EXPORTERS,
      default: 'none',
      effect: ConfigEffect.OTEL,
    },
    OTEL_METRICS_EXPORTER: {
      type: 'enum',
      allowed: OTEL_EXPORTERS,
      default: 'none',
      effect: ConfigEffect.OTEL,
    },
    OTEL_LOGS_EXPORTER: {
      type: 'enum',
      allowed: OTEL_EXPORTERS,
      default: 'none',
      effect: ConfigEffect.OTEL,
    },
  };

/** 키에 해당하는 정의를 반환합니다. 목록에 없으면 undefined */
export function getConfigDefinition(
  key: string,
): ConfigKeyDefinition | undefined {
  if (Object.prototype.hasOwnProperty.call(CONFIG_DEFINITIONS, key)) {
    return CONFIG_DEFINITIONS[key];
  }
  if (WEB3SIGNER_CHAIN_URL_PATTERN.test(key)) {
    return WEB3SIGNER_CHAIN_URL_DEFINITION;
  }
  return undefined;
}

export function isSecretConfigKey(key: string): boolean {
  return getConfigDefinition(key)?.secret === true;
}

/** 변경된 키 중 지정한 후속 처리(effect)가 필요한 키가 있는지 */
export function hasConfigEffect(
  changedKeys: readonly string[],
  effect: ConfigEffect,
): boolean {
  return changedKeys.some((key) => getConfigDefinition(key)?.effect === effect);
}
