/**
 * 로그 정책 (마스킹, http 필드, error 필드, 보관 기간).
 *
 * - 기본값은 DEFAULT_LOG_POLICY. 관계사·회사별로 다른 정책은 main.ts 의 setupLogger({ policy }) 로 넘긴다.
 * - 안전 하한선: 기록 금지 키워드는 추가만 가능하고 기본 목록은 줄일 수 없다.
 * - 보안 정책이므로 app_configs / 환경변수가 아니라 코드(PR 리뷰)로만 바꾼다.
 * - otel-trace.ts 가 http 계측보다 먼저 import 하므로 다른 모듈을 import 하지 않는다.
 */

// ===========================================================================
// 1. 타입
// ===========================================================================

export const HTTP_LOG_FIELDS = [
  'remote_ip',
  'method',
  'path',
  'query',
  'status_code',
  'duration_ms',
] as const;
export type HttpLogField = (typeof HTTP_LOG_FIELDS)[number];

export const ERROR_LOG_FIELDS = ['type', 'message', 'code', 'stack'] as const;
export type ErrorLogField = (typeof ERROR_LOG_FIELDS)[number];

/** 서비스가 넘기는 정책. 지정한 항목만 기본값을 덮어쓴다 */
export interface LogPolicy {
  masking?: {
    /** 기록 금지 키워드 추가 (기본 목록은 줄일 수 없음) */
    redactKeywords?: { add?: string[] };
    /** 부분 마스킹 키워드 추가 / 제외 */
    partialKeywords?: { add?: string[]; remove?: string[] };
    /** 부분 마스킹 키워드를 기록 금지로 강화 */
    partialToRedact?: string[];
    /** 부분 마스킹 시 앞에서부터 남길 글자 수 (기본 10) */
    visibleLength?: number;
    /** 가린 값 표시 (기본 '********') */
    mask?: string;
  };
  http?: {
    /** 기록하지 않을 http 하위 필드 (기본: 전부 기록) */
    excludeFields?: HttpLogField[];
    /**
     * 정상 응답(4xx/5xx 제외) 시 요청 완료 로그 자체를 남기지 않을 경로. '/a' 는 '/a', '/a/...' 에 적용
     * 예) ['/health', '/metrics']. 기본은 없음 (헬스체크도 기록)
     */
    excludePaths?: string[];
  };
  error?: {
    /**
     * 기록하지 않을 error 하위 필드 (기본: 전부 기록)
     * 예) ['stack']: stack 미기록. stack 은 기록하더라도 4xx 응답 로그에는 남기지 않는다
     */
    excludeFields?: ErrorLogField[];
  };
  retention?: {
    /** application 파일 보관 일수 (기본 14) */
    applicationDays?: number;
    /** error 파일 보관 일수 (기본 30) */
    errorDays?: number;
  };
}

/** 기본값과 합쳐 모든 값이 채워진 정책 */
export interface ResolvedLogPolicy {
  masking: {
    redactKeywords: readonly string[];
    partialKeywords: readonly string[];
    visibleLength: number;
    mask: string;
  };
  http: {
    fields: readonly HttpLogField[];
    excludePaths: readonly string[];
  };
  error: {
    fields: readonly ErrorLogField[];
  };
  retention: {
    applicationDays: number;
    errorDays: number;
  };
}

// ===========================================================================
// 2. 기본 정책
// ===========================================================================

/** 기록 금지: 필드명에 포함되면 값 전체를 가림 */
const BASE_REDACT_KEYWORDS = [
  // Private Key, Seed, Mnemonic, MPC Key Share
  'privateKey',
  'seed',
  'mnemonic',
  'keyShare',
  // API Key, x-api-key, Authorization
  'apiKey',
  'authorization',
  'accessToken',
  'refreshToken',
  'cookie',
  // DB/Redis 비밀번호, Secret
  'password',
  'passwd',
  'secret',
];

/** 부분 마스킹: 필드명이 이걸로 끝나면 앞 N자 + 길이만 남김 */
const BASE_PARTIAL_KEYWORDS = [
  'signature',
  'signedTx',
  'signedTransaction',
  'rawTx',
  'rawTransaction',
  'publicKey',
  'pubKey',
  'digest',
];

export const DEFAULT_LOG_POLICY: ResolvedLogPolicy = {
  masking: {
    redactKeywords: BASE_REDACT_KEYWORDS,
    partialKeywords: BASE_PARTIAL_KEYWORDS,
    visibleLength: 10,
    // app_configs 비밀값 마스킹(SECRET_MASK)과 같은 문자열
    mask: '********',
  },
  http: {
    // 최종 기록 필드 (기본: 전부)
    fields: HTTP_LOG_FIELDS,
    excludePaths: [],
  },
  error: {
    // 최종 기록 필드 (기본: 전부)
    fields: ERROR_LOG_FIELDS,
  },
  retention: { applicationDays: 14, errorDays: 30 },
};

// ===========================================================================
// 3. 정책 합치기
// ===========================================================================

/** privateKey / private_key / PRIVATE-KEY → 'privatekey' */
export const normalizeKey = (key: string): string =>
  key.toLowerCase().replace(/[-_\s]/g, '');

/** 정규화 기준으로 중복 제거 (먼저 나온 표기 유지) */
function uniqueKeywords(list: readonly string[]): string[] {
  const seen = new Set<string>();
  return list.filter((k) => {
    const n = normalizeKey(k);
    if (!n || seen.has(n)) return false;
    seen.add(n);
    return true;
  });
}

/** 허용 목록에 없는 필드가 있으면 오류, 아니면 제외하고 남은 필드 */
function remainingFields<T extends string>(
  name: string,
  all: readonly T[],
  exclude: readonly T[] = [],
): T[] {
  const unknown = exclude.filter((f) => !all.includes(f));
  if (unknown.length > 0) {
    throw new Error(`LogPolicy.${name} has unknown field(s): ${unknown.join(', ')}`);
  }
  return all.filter((f) => !exclude.includes(f));
}

function positiveInt(name: string, value: number): number {
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`LogPolicy.${name} must be a positive integer (got ${value})`);
  }
  return value;
}

/** 기본 정책에 서비스 정책을 합친다. 잘못된 값이면 기동 시점에 오류 */
export function resolveLogPolicy(policy: LogPolicy = {}): ResolvedLogPolicy {
  const base = DEFAULT_LOG_POLICY;
  const m = policy.masking ?? {};

  const toRedact = new Set((m.partialToRedact ?? []).map(normalizeKey));
  const removed = new Set((m.partialKeywords?.remove ?? []).map(normalizeKey));

  const redactKeywords = uniqueKeywords([
    ...base.masking.redactKeywords,
    ...(m.redactKeywords?.add ?? []),
    ...(m.partialToRedact ?? []),
  ]);
  const partialKeywords = uniqueKeywords([
    ...base.masking.partialKeywords,
    ...(m.partialKeywords?.add ?? []),
  ]).filter((k) => !removed.has(normalizeKey(k)) && !toRedact.has(normalizeKey(k)));

  const visibleLength = m.visibleLength ?? base.masking.visibleLength;
  if (!Number.isInteger(visibleLength) || visibleLength < 0) {
    throw new Error(
      `LogPolicy.masking.visibleLength must be a non-negative integer (got ${visibleLength})`,
    );
  }
  const mask = m.mask ?? base.masking.mask;
  if (!mask) throw new Error('LogPolicy.masking.mask must not be empty');

  const httpFields = remainingFields(
    'http.excludeFields',
    base.http.fields,
    policy.http?.excludeFields,
  );
  const errorFields = remainingFields(
    'error.excludeFields',
    base.error.fields,
    policy.error?.excludeFields,
  );

  const r = policy.retention ?? {};
  return {
    masking: { redactKeywords, partialKeywords, visibleLength, mask },
    http: {
      fields: httpFields,
      excludePaths: policy.http?.excludePaths ?? base.http.excludePaths,
    },
    error: { fields: errorFields },
    retention: {
      applicationDays: positiveInt(
        'retention.applicationDays',
        r.applicationDays ?? base.retention.applicationDays,
      ),
      errorDays: positiveInt('retention.errorDays', r.errorDays ?? base.retention.errorDays),
    },
  };
}

// ===========================================================================
// 4. 현재 적용 중인 정책 (프로세스당 1개)
// ===========================================================================

let activePolicy: ResolvedLogPolicy = DEFAULT_LOG_POLICY;

export function getLogPolicy(): ResolvedLogPolicy {
  return activePolicy;
}

/** setupLogger 가 호출한다. 서비스 코드에서 직접 부르지 않는다 */
export function setLogPolicy(policy: ResolvedLogPolicy): void {
  activePolicy = policy;
}

/** 헬스체크 요청인지: /health, /<global prefix>/health (쿼리스트링 무시). trace(Span 생성) 제외에만 쓴다 */
export function isHealthCheckPath(url: string | undefined): boolean {
  return /(^|\/)health\/?$/.test((url ?? '').split('?')[0]);
}

/** 정상 응답 시 요청 완료 로그를 남기지 않을 경로인지 (정책의 excludePaths) */
export function isLogExcludedPath(url: string | undefined): boolean {
  const path = (url ?? '').split('?')[0];
  return activePolicy.http.excludePaths.some(
    (p) => path === p || path.startsWith(`${p.replace(/\/$/, '')}/`),
  );
}
