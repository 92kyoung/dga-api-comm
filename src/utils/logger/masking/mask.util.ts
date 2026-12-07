/**
 * 로그 마스킹 유틸.
 *
 * ┌─────────────────────────────────────────────────────────────────────────┐
 * │ 어디서 호출되나                                                         │
 * │   standardFormat (formats/standard.format.ts) 이 모든 로그에 1회 적용   │
 * │     - message, stack   → maskText()   : 문자열 패턴으로 찾아서 가림     │
 * │     - data, http       → maskData()   : 필드명을 보고 가림 (+ 문자열 값 │
 * │                                          에는 maskText 도 적용)         │
 * │   마스킹 후 Console / application / error 로 갈라지므로 결과가 항상 같다 │
 * └─────────────────────────────────────────────────────────────────────────┘
 *
 * 처리 방식 3가지 (정책 목록은 masking.constants.ts)
 *
 *   1) 기록 금지 (redact) : 값 전체를 '[REDACTED]' 로 치환
 *        { privateKey: '0xabc...' }          → { privateKey: '[REDACTED]' }
 *   2) 부분 마스킹 (mask)  : 앞 10자 + 전체 길이만 남김
 *        { signature: '0x1b2c3d4e5f...' }    → { signature: '0x1b2c3d4e...(len=132)' }
 *   3) 그대로 (keep)       : 단, 문자열 값 안에 민감정보 패턴이 있으면 그 부분만 가림
 *        { note: 'apiKey=sk-123 used' }      → { note: 'apiKey=[REDACTED] used' }
 *
 * 원본 객체는 절대 변경하지 않고 항상 "새 객체"를 만들어 반환한다.
 */
import {
  LONG_HEX_MIN_LENGTH,
  MASK_KEYWORDS,
  MASK_MAX_DEPTH,
  MASK_VISIBLE_LENGTH,
  REDACT_KEYWORDS,
  REDACTED,
  SENSITIVE_NAME_PATTERN,
} from './masking.constants';

export type KeyPolicy = 'redact' | 'mask' | 'keep';

/**
 * 필드명 정규화: 소문자로 바꾸고 '-', '_', 공백을 제거한다.
 * 표기법이 달라도 같은 필드로 판단하기 위함.
 *   privateKey / private_key / PRIVATE-KEY → 'privatekey'
 *   x-api-key  / X_API_KEY   / xApiKey     → 'xapikey'
 */
const normalizeKey = (key: string): string =>
  key.toLowerCase().replace(/[-_\s]/g, '');

/**
 * 필드명 하나를 보고 처리 방식을 결정한다. 우선순위: 기록 금지 > 부분 마스킹 > 그대로
 *
 * - 기록 금지: 키워드를 "포함"하면 해당 (부분 일치라 넓게 잡는다)
 *     'password' 키워드 → dbPassword, redisPassword, passwordHash 모두 차단
 * - 부분 마스킹: 키워드로 "끝나면" 해당 (복수형 's' 포함)
 *     'signature' 키워드 → txSignature, signatures 는 해당 / signatureType 은 해당 안 됨
 *     (signatureType: 'ECDSA' 같은 메타 정보까지 가리지 않기 위해 endsWith 사용)
 */
export function getKeyPolicy(key: string): KeyPolicy {
  const k = normalizeKey(key);
  if (REDACT_KEYWORDS.some((t) => k.includes(t))) return 'redact';
  if (MASK_KEYWORDS.some((t) => k.endsWith(t) || k.endsWith(`${t}s`))) {
    return 'mask';
  }
  return 'keep';
}

/**
 * 부분 마스킹: 앞 10자(MASK_VISIBLE_LENGTH) + 전체 길이만 남긴다.
 *   '0x1b2c3d4e5f...(132자)' → '0x1b2c3d4e...(len=132)'
 *
 * 10자 이하인 값은 앞 10자를 보여주면 전체가 노출되므로 값을 아예 숨기고 길이만 남긴다.
 *   '0x1234' → '[MASKED](len=6)'
 *
 * 앞부분과 길이를 남기는 이유: 장애 분석 시 "어떤 서명/키였는지" 대조는 가능하되
 * 전체 값은 복원할 수 없게 하기 위함.
 */
export function maskPartial(value: string): string {
  if (value.length <= MASK_VISIBLE_LENGTH) {
    return `[MASKED](len=${value.length})`;
  }
  return `${value.slice(0, MASK_VISIBLE_LENGTH)}...(len=${value.length})`;
}

// ---------------------------------------------------------------------------
// 문자열 마스킹 (message, stack, 구조화되지 않은 문자열 값)
//
// 필드명이 없는 "그냥 문자열" 안에서 민감정보를 찾아야 하므로 정규식 패턴으로 처리한다.
// 예외 메시지에 개발자가 실수로 값을 이어 붙인 경우 등을 잡기 위한 2차 방어선.
// ---------------------------------------------------------------------------

/**
 * [패턴 1] 인증 스킴: 'Bearer xxx' / 'Basic xxx'
 *   'token Bearer eyJhbGci...'          → 'token Bearer [REDACTED]'
 * 스킴 이름(Bearer/Basic)은 남기고 토큰 부분만 가린다.
 * 단, 앞에 'Authorization:' 이 붙어 있으면 이어지는 패턴 2 가 스킴 이름까지 가린다.
 *   'Authorization: Bearer eyJhbGci...' → 'Authorization: [REDACTED] [REDACTED]'
 */
const AUTH_SCHEME_REGEX = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi;

/**
 * [패턴 2] 키-값 형태: 민감한 이름 뒤에 ':' 또는 '=' 와 값이 오는 경우
 *
 *   그룹1 (prefix, 그대로 남김) : 민감한 이름 + (따옴표) + 구분자(: 또는 =) + 공백
 *   그룹2 (value, 가림)         : 아래 4가지 형태 중 하나
 *     \"...\"   JSON 이 한 번 더 문자열로 감싸진 경우   {\"secret\":\"abc\"}
 *     "..."     JSON / 큰따옴표                         "apiKey":"sk-123"
 *     '...'     작은따옴표                              password: 'p@ss'
 *     토큰      따옴표 없이 공백/구분자(, ; & } ]) 전까지 privateKey=0xdead...
 *
 * 민감한 이름 목록은 SENSITIVE_NAME_PATTERN (masking.constants.ts) — 앞뒤에 다른 글자가
 * 붙어도 잡는다. (gasPayerPrivateKey=..., x-api-key: ...)
 */
const KEY_VALUE_REGEX = new RegExp(
  String.raw`(${SENSITIVE_NAME_PATTERN}\\?["']?\s*[:=]\s*)(\\"[^"]*?\\"|"[^"]*"|'[^']*'|[^\s"'\\,;&}\]]+)`,
  'gi',
);

/**
 * [패턴 3] 긴 hex: 128자 이상 연속된 hex (0x 접두어 선택)
 *   서명(130~132자), 비압축 공개키(128~130자), Raw Tx 등으로 추정 → 부분 마스킹
 *
 * 64자 hex 는 잡지 않는다. private key 와 tx hash 가 둘 다 64자라 구분할 수 없고,
 * tx hash 는 장애 추적에 꼭 필요한 값이기 때문. (→ private key 는 필드명/키-값 패턴으로 잡는다)
 */
const LONG_HEX_REGEX = new RegExp(
  String.raw`\b(?:0x)?[0-9a-fA-F]{${LONG_HEX_MIN_LENGTH},}\b`,
  'g',
);

/**
 * 문자열 안의 민감정보를 찾아 마스킹. 패턴 1 → 2 → 3 순서로 적용.
 *
 *   'HSM call failed: privateKey=0xdead apiKey="sk-1" Authorization: Bearer abc.def'
 *   → 'HSM call failed: privateKey=[REDACTED] apiKey="[REDACTED]" Authorization: [REDACTED] [REDACTED]'
 */
export function maskText(text: string): string {
  if (!text) return text;
  return (
    text
      // 1) Bearer/Basic 토큰
      .replace(
        AUTH_SCHEME_REGEX,
        (_m, scheme: string) => `${scheme} ${REDACTED}`,
      )
      // 2) 키-값. 원래 따옴표 형태를 유지해야 JSON 문자열 등이 깨지지 않는다.
      .replace(KEY_VALUE_REGEX, (_m, prefix: string, value: string) => {
        if (value.startsWith('\\"')) return `${prefix}\\"${REDACTED}\\"`;
        if (value.startsWith('"')) return `${prefix}"${REDACTED}"`;
        if (value.startsWith("'")) return `${prefix}'${REDACTED}'`;
        return `${prefix}${REDACTED}`;
      })
      // 3) 128자 이상 hex → 앞 10자 + 길이
      .replace(LONG_HEX_REGEX, (m) => maskPartial(m))
  );
}

// ---------------------------------------------------------------------------
// 구조화 데이터 마스킹 (중첩 객체/배열 포함)
//
// data / http 객체를 재귀적으로 돌며 "필드명"을 기준으로 처리한다.
// ---------------------------------------------------------------------------

/**
 * Error 객체를 로그용 평범한 객체로 변환한다.
 * (Error 는 JSON.stringify 하면 '{}' 가 되므로 필요한 필드를 직접 꺼낸다)
 *
 *   { name, message(마스킹), code?, cause?(재귀 마스킹) }
 *
 * stack 은 여기 넣지 않는다. 로그 최상위 `stack` 필드에서만 기록해 중복을 피한다.
 */
export function serializeError(
  err: Error,
  depth = 0,
  ancestors = new WeakSet<object>(),
): Record<string, unknown> {
  const out: Record<string, unknown> = {
    name: err.name,
    message: maskText(err.message),
  };
  // DB/네트워크 에러 코드 (ECONNREFUSED, 23505 등) 는 원인 분석에 유용하므로 유지
  const code = (err as { code?: unknown }).code;
  if (typeof code === 'string' || typeof code === 'number') out.code = code;
  // new Error('...', { cause }) 로 감싼 원인 예외도 같은 규칙으로 마스킹
  if (err.cause !== undefined) {
    out.cause = maskData(err.cause, depth + 1, ancestors);
  }
  return out;
}

/**
 * 순회 모드
 * - normal : 기본. 문자열 값에 maskText(패턴 검사)를 적용
 * - mask   : 부분 마스킹 대상 필드의 "하위 전체". 모든 문자열 값을 maskPartial 로 처리
 *            예) { signature: { r: '0x...', s: '0x...' } } → r, s 모두 부분 마스킹
 */
type Mode = 'normal' | 'mask';

/**
 * 값의 타입에 따라 재귀적으로 마스킹한 "새 값"을 반환한다. 원본은 변경하지 않는다.
 *
 * @param depth     현재 중첩 깊이. MASK_MAX_DEPTH(10) 이상이면 '[MaxDepth]' 로 중단
 * @param ancestors 현재 경로의 상위 객체들. 자기 자신을 다시 만나면 '[Circular]' 로 중단
 * @param mode      'mask' 면 상위 필드가 부분 마스킹 대상 (위 Mode 설명 참고)
 *
 * 예)
 *   maskData({
 *     keyId: 'k-1',                      → 'k-1'                (keep)
 *     apiKey: 'sk-live-123',             → '[REDACTED]'         (redact)
 *     txSignature: '0x1b2c...(132자)',   → '0x1b2c3d4e...(len=132)' (mask)
 *     memo: 'password=1234',             → 'password=[REDACTED]' (keep + maskText)
 *     nested: { dbPassword: 'p' },       → { dbPassword: '[REDACTED]' } (재귀)
 *   })
 */
export function maskData(
  value: unknown,
  depth = 0,
  ancestors = new WeakSet<object>(),
  mode: Mode = 'normal',
): unknown {
  if (value === null || value === undefined) return value;

  // ── 1. 원시 타입 ─────────────────────────────────────────────
  switch (typeof value) {
    case 'string':
      // 부분 마스킹 대상 하위면 앞 10자만, 아니면 문자열 패턴 검사
      return mode === 'mask' ? maskPartial(value) : maskText(value);
    case 'bigint':
      // JSON 으로 직렬화할 수 없으므로 문자열로 변환 (wei 금액 등)
      return value.toString();
    case 'function':
    case 'symbol':
      // 로그에 의미 없는 값은 제거
      return undefined;
    case 'object':
      break; // 아래에서 처리
    default:
      return value; // number, boolean 은 그대로 (chainId, amount 등)
  }

  // ── 2. 무한 루프 / 과도한 비용 방지 ───────────────────────────
  const obj = value as object;
  if (depth >= MASK_MAX_DEPTH) return '[MaxDepth]';
  if (ancestors.has(obj)) return '[Circular]'; // a.self = a 같은 순환 참조

  // ── 3. 그대로 펼치면 안 되는 특수 객체 ─────────────────────────
  if (obj instanceof Date) return obj.toISOString();
  if (ArrayBuffer.isView(obj) || obj instanceof ArrayBuffer) {
    // Buffer/Uint8Array (키, 서명 바이트일 수 있음) → 내용은 버리고 길이만
    return `[Binary len=${obj.byteLength}]`;
  }

  // ── 4. 컨테이너 객체: 하위 값들을 재귀 처리 ──────────────────
  // ancestors 는 "현재 경로"만 추적한다. 처리 후 finally 에서 제거하므로,
  // 같은 객체가 형제 위치에 두 번 나오는 경우는 순환으로 오인하지 않는다.
  ancestors.add(obj);
  try {
    if (obj instanceof Error) return serializeError(obj, depth, ancestors);

    // 배열/Set: 원소마다 같은 mode 로 재귀 (필드명이 없으므로 상위 정책을 물려받음)
    if (Array.isArray(obj)) {
      return obj.map((v) => maskData(v, depth + 1, ancestors, mode));
    }
    if (obj instanceof Set) {
      return [...obj].map((v) => maskData(v, depth + 1, ancestors, mode));
    }

    // BigNumber, Decimal 등 toJSON 을 제공하는 객체는 직렬화 결과를 기준으로 처리
    // (내부 필드 _hex, _isBigNumber 대신 실제로 출력될 값을 마스킹)
    const toJSON = (obj as { toJSON?: unknown }).toJSON;
    if (typeof toJSON === 'function') {
      return maskData(toJSON.call(obj), depth + 1, ancestors, mode);
    }

    // Map 은 일반 객체처럼 [키, 값] 목록으로 변환
    const entries: [string, unknown][] =
      obj instanceof Map
        ? [...obj.entries()].map(([k, v]) => [String(k), v])
        : Object.entries(obj);

    // ── 5. 필드명 기준 정책 적용 (핵심) ─────────────────────────
    const out: Record<string, unknown> = {};
    for (const [key, v] of entries) {
      const policy = getKeyPolicy(key);
      if (policy === 'redact') {
        // 기록 금지: 값이 객체든 배열이든 통째로 [REDACTED]. 하위를 들여다보지 않는다.
        // (부분 마스킹 하위에 있어도 redact 가 우선)
        out[key] = REDACTED;
      } else if (policy === 'mask' || mode === 'mask') {
        // 부분 마스킹: 이 필드 아래의 모든 문자열을 앞 10자 + 길이로
        out[key] = maskData(v, depth + 1, ancestors, 'mask');
      } else {
        // 그대로: 하위로 내려가며 계속 필드명 검사 + 문자열 패턴 검사
        out[key] = maskData(v, depth + 1, ancestors, 'normal');
      }
    }
    return out;
  } finally {
    ancestors.delete(obj);
  }
}
