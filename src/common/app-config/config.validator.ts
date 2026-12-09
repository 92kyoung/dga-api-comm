import { Logger } from '@nestjs/common';
import { ConfigCipher, isEncryptedValue } from '../crypto/config-cipher';
import {
  CONFIG_DEFINITIONS,
  ConfigKeyDefinition,
  ConfigValue,
  SECRET_MASK,
  getConfigDefinition,
} from './config.definitions';

/** RDB(app_configs)에서 읽은 원본 값: key → value(문자열 또는 null) */
export type RawConfigRows = Record<string, string | null | undefined>;

export interface ConfigValidationError {
  key: string;
  /** 문제가 된 원본 값 (비밀값은 항상 마스킹) */
  value: string;
  reason: string;
}

export interface ConfigValidationResult {
  /** 오류가 하나도 없으면 true */
  ok: boolean;
  /** 타입 변환 + 기본값이 적용된 값 (미설정 키는 포함되지 않음) */
  values: Record<string, ConfigValue>;
  errors: ConfigValidationError[];
  /** 키 목록에 없어 무시한 키 */
  ignoredKeys: string[];
  /** ENC(...) 로 저장되어 복호화한 키 */
  encryptedKeys: string[];
}

const logger = new Logger('ConfigValidator');

/** 키 없는 암호화기: 평문은 그대로, ENC(...) 는 복호화 불가 오류 */
const NO_CIPHER = ConfigCipher.fromKey(undefined);

type ParseResult =
  { ok: true; value: ConfigValue } | { ok: false; reason: string };

function parseValue(def: ConfigKeyDefinition, raw: string): ParseResult {
  switch (def.type) {
    case 'number': {
      if (!/^-?\d+$/.test(raw)) {
        return { ok: false, reason: 'must be an integer' };
      }
      const n = Number(raw);
      if (!Number.isSafeInteger(n)) {
        return { ok: false, reason: 'integer out of range' };
      }
      if (def.min !== undefined && n < def.min) {
        return { ok: false, reason: `must be >= ${def.min}` };
      }
      if (def.max !== undefined && n > def.max) {
        return { ok: false, reason: `must be <= ${def.max}` };
      }
      return { ok: true, value: n };
    }
    case 'boolean': {
      const lower = raw.toLowerCase();
      if (lower === 'true') return { ok: true, value: true };
      if (lower === 'false') return { ok: true, value: false };
      return { ok: false, reason: "must be 'true' or 'false'" };
    }
    case 'enum': {
      const allowed = def.allowed ?? [];
      if (!allowed.includes(raw)) {
        return { ok: false, reason: `must be one of: ${allowed.join(', ')}` };
      }
      return { ok: true, value: raw };
    }
    case 'url': {
      let url: URL;
      try {
        url = new URL(raw);
      } catch {
        return { ok: false, reason: 'must be a valid URL' };
      }
      if (url.protocol !== 'http:' && url.protocol !== 'https:') {
        return { ok: false, reason: 'URL must use http or https' };
      }
      return { ok: true, value: raw };
    }
    case 'string':
    default:
      return { ok: true, value: raw };
  }
}

/**
 * app_configs 원본 값을 검증하고 타입 변환 + 기본값을 적용합니다.
 *
 * - 키 목록에 없는 키: 무시 + 경고 로그 (WEB3SIGNER_URL_<chainId> 패턴은 허용)
 * - 빈 값(null, 공백): 미설정으로 보고 기본값 적용, 기본값 없으면 미설정 유지
 * - 타입 오류: errors 에 모아 ok=false 로 반환 (호출자가 재로딩을 거부)
 * - ENC(...) 값: 비밀값(secret) 키만 허용, cipher 로 복호화한 평문을 values 에 넣음
 *   복호화 실패(키 없음·키 다름·값 깨짐)는 타입 오류와 같이 errors 로 처리
 *   → 원본(rows, Redis 캐시)에는 ENC 그대로, 평문은 반환값(메모리)에만 존재
 * - 오류의 value 는 비밀값이면 마스킹합니다. (로그·응답에 평문/암호문이 남지 않게)
 */
export function validateConfigs(
  rows: RawConfigRows,
  cipher: ConfigCipher = NO_CIPHER,
): ConfigValidationResult {
  const values: Record<string, ConfigValue> = {};
  const errors: ConfigValidationError[] = [];
  const ignoredKeys: string[] = [];
  const encryptedKeys: string[] = [];

  for (const [key, rawValue] of Object.entries(rows)) {
    const def = getConfigDefinition(key);
    if (!def) {
      ignoredKeys.push(key);
      logger.warn(`Unknown config key ignored: ${key}`);
      continue;
    }

    const trimmed = (rawValue ?? '').trim();
    if (trimmed === '') {
      continue; // 아래 기본값 단계에서 처리
    }
    const shown = def.secret ? SECRET_MASK : trimmed;

    let plain = trimmed;
    if (isEncryptedValue(trimmed)) {
      if (!def.secret) {
        errors.push({
          key,
          value: shown,
          reason: 'encrypted value (ENC) is only allowed for secret keys',
        });
        continue;
      }
      try {
        plain = cipher.decrypt(trimmed).trim();
      } catch (err) {
        errors.push({ key, value: shown, reason: (err as Error).message });
        continue;
      }
      encryptedKeys.push(key);
      if (plain === '') {
        continue; // 빈 값을 암호화한 경우: 미설정과 같게 처리
      }
    }

    const parsed = parseValue(def, plain);
    if (parsed.ok) {
      values[key] = parsed.value;
    } else {
      errors.push({ key, value: shown, reason: parsed.reason });
    }
  }

  // 미설정 키(빈 값 또는 행 없음)에 기본값 적용
  for (const [key, def] of Object.entries(CONFIG_DEFINITIONS)) {
    const hasError = errors.some((e) => e.key === key);
    if (!(key in values) && !hasError && def.default !== undefined) {
      values[key] = def.default;
    }
  }

  return {
    ok: errors.length === 0,
    values,
    errors,
    ignoredKeys,
    encryptedKeys: encryptedKeys.sort(),
  };
}
