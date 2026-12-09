import { createCipheriv, createDecipheriv, randomBytes } from 'crypto';

/** 마스터 키를 담는 환경변수 이름 */
export const CONFIG_ENCRYPTION_KEY_ENV = 'CONFIG_ENCRYPTION_KEY';

const ALGORITHM = 'aes-256-gcm';
const VERSION = 'v1';
const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;

/** ENC(...) 로 감싼 값인지 판별 (앞뒤 공백 허용) */
const ENC_PATTERN = /^ENC\((.*)\)$/s;
/** v1 페이로드: base64(iv 12 + tag 16 + 암호문) */
const V1_PAYLOAD_PATTERN = /^v1:([A-Za-z0-9+/]+={0,2})$/;
/** 32바이트를 표준 base64 로 인코딩하면 정확히 44자 (끝 '=' 1개) */
const KEY_PATTERN = /^[A-Za-z0-9+/]{43}=$/;

/**
 * 암호화 관련 오류. 메시지에는 평문이나 키를 절대 넣지 않습니다.
 */
export class ConfigCipherError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigCipherError';
  }
}

/** 값이 ENC(...) 형식인지 */
export function isEncryptedValue(value: unknown): value is string {
  return typeof value === 'string' && ENC_PATTERN.test(value.trim());
}

/**
 * [ConfigCipher] 설정값 암호화/복호화 (AES-256-GCM)
 *
 * 형식: ENC(v1:<base64(iv 12바이트 + 인증 태그 16바이트 + 암호문)>)
 * - 같은 평문도 매번 다른 암호문이 나옵니다. (iv 무작위)
 * - 인증 태그로 키가 다르거나 값이 변조되면 복호화가 실패합니다.
 *
 * 마스터 키: CONFIG_ENCRYPTION_KEY = 32바이트를 base64 로 인코딩한 값 (openssl rand -base64 32)
 * - 키가 없으면 비활성: 평문은 그대로 통과, ENC(...) 는 복호화할 수 없어 오류
 */
export class ConfigCipher {
  private constructor(private readonly key: Buffer | null) {}

  /** base64 키로 생성. 비어 있으면 비활성, 형식이 틀리면 오류 */
  static fromKey(base64Key?: string | null): ConfigCipher {
    const trimmed = base64Key?.trim();
    if (!trimmed) {
      return new ConfigCipher(null);
    }
    if (!KEY_PATTERN.test(trimmed)) {
      throw new ConfigCipherError(
        `${CONFIG_ENCRYPTION_KEY_ENV} must be ${KEY_BYTES} bytes encoded as base64 (44 chars, e.g. openssl rand -base64 32)`,
      );
    }
    return new ConfigCipher(Buffer.from(trimmed, 'base64'));
  }

  /** 환경변수 CONFIG_ENCRYPTION_KEY 로 생성 */
  static fromEnv(env: NodeJS.ProcessEnv = process.env): ConfigCipher {
    return ConfigCipher.fromKey(env[CONFIG_ENCRYPTION_KEY_ENV]);
  }

  /** 새 마스터 키 생성 (base64) */
  static generateKey(): string {
    return randomBytes(KEY_BYTES).toString('base64');
  }

  /** 마스터 키가 설정되어 있는지 */
  get enabled(): boolean {
    return this.key !== null;
  }

  /** 평문 → ENC(v1:...). 키가 없으면 오류 */
  encrypt(plain: string): string {
    const key = this.requireKey('encrypt');
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv(ALGORITHM, key, iv);
    const ciphertext = Buffer.concat([
      cipher.update(plain, 'utf8'),
      cipher.final(),
    ]);
    const tag = cipher.getAuthTag();
    const payload = Buffer.concat([iv, tag, ciphertext]).toString('base64');
    return `ENC(${VERSION}:${payload})`;
  }

  /**
   * ENC(...) 면 복호화하고, 평문이면 그대로 돌려줍니다.
   * 키가 없거나, 키가 다르거나, 값이 깨졌으면 오류.
   */
  decrypt(value: string): string {
    if (!isEncryptedValue(value)) {
      return value;
    }
    const key = this.requireKey('decrypt');
    const inner = ENC_PATTERN.exec(value.trim())?.[1] ?? '';

    const match = V1_PAYLOAD_PATTERN.exec(inner);
    if (!match) {
      throw new ConfigCipherError(
        'unsupported encrypted value format (expected ENC(v1:<base64>))',
      );
    }
    const raw = Buffer.from(match[1], 'base64');
    if (raw.length < IV_BYTES + TAG_BYTES) {
      throw new ConfigCipherError('encrypted value is too short');
    }

    const iv = raw.subarray(0, IV_BYTES);
    const tag = raw.subarray(IV_BYTES, IV_BYTES + TAG_BYTES);
    const ciphertext = raw.subarray(IV_BYTES + TAG_BYTES);
    try {
      const decipher = createDecipheriv(ALGORITHM, key, iv);
      decipher.setAuthTag(tag);
      return Buffer.concat([
        decipher.update(ciphertext),
        decipher.final(),
      ]).toString('utf8');
    } catch {
      throw new ConfigCipherError(
        'decryption failed (wrong CONFIG_ENCRYPTION_KEY or corrupted value)',
      );
    }
  }

  private requireKey(action: 'encrypt' | 'decrypt'): Buffer {
    if (!this.key) {
      throw new ConfigCipherError(
        `${CONFIG_ENCRYPTION_KEY_ENV} is not set, cannot ${action} config value`,
      );
    }
    return this.key;
  }
}
