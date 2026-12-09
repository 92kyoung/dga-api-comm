/**
 * 로그 마스킹. 자세한 정책은 docs/masking.md 참고
 *   - maskText : 문자열(message, stack)에서 패턴으로 찾아 가림
 *   - maskData : 객체(data, http)를 필드명 기준으로 가림. 원본은 바꾸지 않는다
 */

import { SECRET_MASK } from '../../app-config/config.definitions';

// ===========================================================================
// 1. 정책
// ===========================================================================

/** 가린 값. app_configs 비밀값·접속 URL 마스킹과 같은 문자열을 쓴다 */
export const REDACTED = SECRET_MASK;

/** 기록 금지: 필드명에 포함되면 값 전체를 REDACTED(********) 로 */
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

/** 부분 마스킹: 필드명이 이걸로 끝나면 앞 10자 + 길이만 남김 */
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

export const MASK_VISIBLE_LENGTH = 10;
export const MASK_MAX_DEPTH = 10;

/**
 * 문자열 안의 민감 필드명 (privateKey=..., apiKey: ...)
 * 맨 앞 (?<![\w-]) 는 긴 문자열에서 느려지지 않게 하는 성능용
 */
export const SENSITIVE_NAME_PATTERN = String.raw`(?<![\w-])[\w-]*(?:private[-_]?key|seed|mnemonic|key[-_]?share|api[-_]?key|authorization|access[-_]?token|refresh[-_]?token|password|passwd|secret)[\w-]*`;

/** 이 길이 이상의 hex 는 서명/공개키로 보고 부분 마스킹 (64자 tx hash 는 남김) */
export const LONG_HEX_MIN_LENGTH = 128;

// ===========================================================================
// 2. 처리
// ===========================================================================

export type KeyPolicy = 'redact' | 'mask' | 'keep';

/** privateKey / private_key / PRIVATE-KEY → 'privatekey' */
const normalizeKey = (key: string): string =>
  key.toLowerCase().replace(/[-_\s]/g, '');

/** 필드명 → 처리 방식. 기록 금지 > 부분 마스킹 > 그대로 */
export function getKeyPolicy(key: string): KeyPolicy {
  const k = normalizeKey(key);
  if (REDACT_KEYWORDS.some((t) => k.includes(t))) return 'redact';
  if (MASK_KEYWORDS.some((t) => k.endsWith(t) || k.endsWith(`${t}s`))) {
    return 'mask';
  }
  return 'keep';
}

/** '0x1b2c3d4e5f...' → '0x1b2c3d4e...(len=132)', 짧은 값 → '[MASKED](len=6)' */
export function maskPartial(value: string): string {
  if (value.length <= MASK_VISIBLE_LENGTH) {
    return `[MASKED](len=${value.length})`;
  }
  return `${value.slice(0, MASK_VISIBLE_LENGTH)}...(len=${value.length})`;
}

// --- 문자열 마스킹 ---

/** 'postgres://user:pass@host' → 'postgres://user:********@host' (DB/Redis 드라이버 오류에 섞인 접속 URL) */
const URL_PASSWORD_REGEX = /\b([a-z][a-z0-9+.-]*:\/\/[^\s:@/]*:)[^\s@/]+@/gi;

/** 'Bearer xxx' → 'Bearer ********' */
const AUTH_SCHEME_REGEX = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi;

/** privateKey=xxx, "apiKey":"xxx", password: 'xxx' → 값만 ******** */
const KEY_VALUE_REGEX = new RegExp(
  String.raw`(${SENSITIVE_NAME_PATTERN}\\?["']?\s*[:=]\s*)(\\"[^"]*?\\"|"[^"]*"|'[^']*'|[^\s"'\\,;&}\]]+)`,
  'gi',
);

/** 128자 이상 hex → 부분 마스킹 */
const LONG_HEX_REGEX = new RegExp(
  String.raw`\b(?:0x)?[0-9a-fA-F]{${LONG_HEX_MIN_LENGTH},}\b`,
  'g',
);

/** 문자열 안의 민감정보를 마스킹 */
export function maskText(text: string): string {
  if (!text) return text;
  return (
    text
      .replace(
        URL_PASSWORD_REGEX,
        (_m, prefix: string) => `${prefix}${REDACTED}@`,
      )
      .replace(
        AUTH_SCHEME_REGEX,
        (_m, scheme: string) => `${scheme} ${REDACTED}`,
      )
      // 원래 따옴표 형태를 유지해야 JSON 문자열이 깨지지 않는다
      .replace(KEY_VALUE_REGEX, (_m, prefix: string, value: string) => {
        if (value.startsWith('\\"')) return `${prefix}\\"${REDACTED}\\"`;
        if (value.startsWith('"')) return `${prefix}"${REDACTED}"`;
        if (value.startsWith("'")) return `${prefix}'${REDACTED}'`;
        return `${prefix}${REDACTED}`;
      })
      .replace(LONG_HEX_REGEX, (m) => maskPartial(m))
  );
}

// --- error 필드 ---

/** 로그의 `error` 필드 (공통 Schema 2.3) */
export interface ErrorField {
  type: string;
  message: string;
  code?: string | number;
  stack?: string;
}

export function isErrorLike(value: unknown): value is Error {
  return (
    value instanceof Error ||
    (!!value &&
      typeof value === 'object' &&
      typeof (value as Error).message === 'string' &&
      typeof (value as Error).stack === 'string')
  );
}

/**
 * 예외 → `error` 필드 { type, message, code?, stack? }
 */
export function toErrorField(value: unknown, withStack = true): ErrorField {
  if (!isErrorLike(value)) {
    if (value !== null && typeof value === 'object') {
      const message = (value as { message?: unknown }).message;
      return {
        type: value.constructor?.name ?? 'Object',
        message:
          typeof message === 'string'
            ? maskText(message)
            : '[non-error value thrown]',
      };
    }
    return { type: typeof value, message: maskText(String(value)) };
  }

  const out: ErrorField = {
    type: value.name || 'Error',
    message: maskText(value.message),
  };
  const code = (value as { code?: unknown }).code;
  if (typeof code === 'string' || typeof code === 'number') out.code = code;
  if (withStack && value.stack) out.stack = maskText(value.stack);
  return out;
}

// --- 객체 마스킹 ---

/** data 안에 들어간 Error → { name, message, code?, cause? } */
export function serializeError(
  err: Error,
  depth = 0,
  ancestors = new WeakSet<object>(),
): Record<string, unknown> {
  const out: Record<string, unknown> = {
    name: err.name,
    message: maskText(err.message),
  };
  const code = (err as { code?: unknown }).code;
  if (typeof code === 'string' || typeof code === 'number') out.code = code;
  if (err.cause !== undefined) {
    out.cause = maskData(err.cause, depth + 1, ancestors);
  }
  return out;
}

/** mask: 부분 마스킹 대상 필드의 하위 전체 */
type Mode = 'normal' | 'mask';

/** 객체를 재귀로 돌며 마스킹한 새 값을 반환한다 */
export function maskData(
  value: unknown,
  depth = 0,
  ancestors = new WeakSet<object>(),
  mode: Mode = 'normal',
): unknown {
  if (value === null || value === undefined) return value;

  switch (typeof value) {
    case 'string':
      return mode === 'mask' ? maskPartial(value) : maskText(value);
    case 'bigint':
      return value.toString();
    case 'function':
    case 'symbol':
      return undefined;
    case 'object':
      break;
    default:
      return value;
  }

  const obj = value;
  if (depth >= MASK_MAX_DEPTH) return '[MaxDepth]';
  if (ancestors.has(obj)) return '[Circular]';

  if (obj instanceof Date) return obj.toISOString();
  if (ArrayBuffer.isView(obj) || obj instanceof ArrayBuffer) {
    return `[Binary len=${obj.byteLength}]`;
  }

  ancestors.add(obj);
  try {
    if (obj instanceof Error) return serializeError(obj, depth, ancestors);

    if (Array.isArray(obj)) {
      return obj.map((v) => maskData(v, depth + 1, ancestors, mode));
    }
    if (obj instanceof Set) {
      return [...obj].map((v) => maskData(v, depth + 1, ancestors, mode));
    }

    // BigNumber, Decimal 등
    const toJSON = (obj as { toJSON?: unknown }).toJSON;
    if (typeof toJSON === 'function') {
      return maskData(toJSON.call(obj), depth + 1, ancestors, mode);
    }

    const entries: [string, unknown][] =
      obj instanceof Map
        ? [...obj.entries()].map(([k, v]) => [String(k), v])
        : Object.entries(obj);

    const out: Record<string, unknown> = {};
    for (const [key, v] of entries) {
      const policy = getKeyPolicy(key);
      if (policy === 'redact') {
        out[key] = REDACTED;
      } else if (policy === 'mask' || mode === 'mask') {
        out[key] = maskData(v, depth + 1, ancestors, 'mask');
      } else {
        out[key] = maskData(v, depth + 1, ancestors, 'normal');
      }
    }
    return out;
  } finally {
    ancestors.delete(obj);
  }
}
