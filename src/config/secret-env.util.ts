import { ConfigCipher, isEncryptedValue } from '../common/crypto/config-cipher';

/** 복호화한 환경변수 값과, 원래 암호문이었는지 여부 */
export interface ResolvedSecretEnv {
  value: string;
  encrypted: boolean;
}

/**
 * .env 의 접속 URL(DB_URL, REDIS_URL)을 실제 값으로 바꿉니다.
 *
 * - 평문이면 그대로, ENC(...) 면 복호화합니다.
 * - 복호화 결과가 허용된 scheme 의 URL 이 아니면 오류 (잘못된 값을 암호화한 경우를 기동 시점에 잡기 위함)
 * - 오류 메시지에는 어떤 변수인지만 넣고, 값(평문/암호문)은 넣지 않습니다.
 */
export function resolveSecretEnv(
  name: string,
  raw: string,
  cipher: ConfigCipher,
  schemes: readonly string[],
): ResolvedSecretEnv {
  const encrypted = isEncryptedValue(raw);
  let value: string;
  try {
    value = cipher.decrypt(raw);
  } catch (err) {
    throw new Error(`${name}: ${(err as Error).message}`);
  }

  let protocol: string;
  try {
    protocol = new URL(value).protocol.replace(/:$/, '');
  } catch {
    throw new Error(
      `${name}: ${encrypted ? 'decrypted value' : 'value'} is not a valid URL`,
    );
  }
  if (!schemes.includes(protocol)) {
    throw new Error(
      `${name}: scheme must be one of ${schemes.join(', ')} (got ${protocol})`,
    );
  }

  return { value, encrypted };
}
