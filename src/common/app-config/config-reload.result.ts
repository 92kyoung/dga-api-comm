import { ConfigValidationError } from './config.validator';

/** 설정 재로딩 결과 (어드민 재로딩 API 응답으로 그대로 사용) */
export interface ConfigReloadResult {
  /** 검증을 통과해 반영되었으면 true. false 면 기존 설정 유지 */
  ok: boolean;
  /** 재로딩 후 적용 중인 설정 버전 (실패·무변경 시 기존 버전) */
  version: number;
  /** 값이 추가·삭제·변경된 키 */
  changedKeys: string[];
  /** changedKeys 중 재기동해야 반영되는 키 (PORT, GLOBAL_PREFIX, REDIS_KEY_PREFIX) */
  restartRequiredKeys: string[];
  /** 키 목록에 없어 무시한 키 */
  ignoredKeys: string[];
  /** 검증 실패 사유 (ok=false 일 때) */
  errors: ConfigValidationError[];
  /** Redis 캐시 갱신(10단계부터는 다른 인스턴스 전파 포함) 성공 여부 */
  cachePropagated: boolean;
}
