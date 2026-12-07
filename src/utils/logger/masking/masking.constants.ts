/**
 * 공통 마스킹 정책.
 *
 * 필드명은 "소문자 + '-', '_', 공백 제거" 로 정규화한 뒤 비교한다.
 *   예) privateKey, private_key, PRIVATE-KEY  → privatekey
 *       x-api-key, X_API_KEY, apiKey         → xapikey / apikey
 *
 * 서비스별로 필드를 추가해야 하면 이 파일만 수정한다.
 */

export const REDACTED = '[REDACTED]';

/**
 * 기록 금지: 정규화된 필드명에 키워드가 "포함"되면 값 전체를 [REDACTED] 로 치환한다.
 * (dbPassword, redisPassword, clientSecret, gasPayerPrivateKey 등도 함께 차단)
 */
export const REDACT_KEYWORDS: readonly string[] = [
  // Private Key, Seed, Mnemonic, MPC Key Share
  'privatekey',
  'seed',
  'mnemonic',
  'keyshare',
  // API Key, x-api-key, Authorization
  'apikey',
  'authorization',
  'accesstoken',
  'refreshtoken',
  'cookie',
  // DB/Redis 비밀번호, Secret
  'password',
  'passwd',
  'secret',
];

/**
 * 부분 마스킹: 정규화된 필드명이 키워드로 "끝나면" (복수형 포함) 앞 10자 + 전체 길이만 남긴다.
 * (txSignature, gasPayerPublicKey, messageDigest, signatures 등도 함께 처리)
 */
export const MASK_KEYWORDS: readonly string[] = [
  'signature',
  'signedtx',
  'signedtransaction',
  'rawtx',
  'rawtransaction',
  'publickey',
  'pubkey',
  'digest',
];

/** 부분 마스킹 시 노출할 앞자리 길이 */
export const MASK_VISIBLE_LENGTH = 10;

/** 순환 참조/과도한 중첩으로 인한 성능 저하 방지 */
export const MASK_MAX_DEPTH = 10;

/** 문자열(message, stack, 임의 문자열 값)에서 키-값 형태로 등장하는 민감 필드명 */
export const SENSITIVE_NAME_PATTERN = String.raw`[\w-]*(?:private[-_]?key|seed|mnemonic|key[-_]?share|api[-_]?key|authorization|access[-_]?token|refresh[-_]?token|password|passwd|secret)[\w-]*`;

/** 문자열 내 서명/공개키/Raw Tx 로 추정되는 긴 hex (128자 이상) */
export const LONG_HEX_MIN_LENGTH = 128;
