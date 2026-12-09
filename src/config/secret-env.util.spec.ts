import { ConfigCipher } from '../common/crypto/config-cipher';
import { resolveSecretEnv } from './secret-env.util';

const PG = ['postgres', 'postgresql'];
const cipher = ConfigCipher.fromKey(ConfigCipher.generateKey());
const noKey = ConfigCipher.fromKey(undefined);

describe('resolveSecretEnv', () => {
  it('returns plaintext as is (encrypted=false), with or without a key', () => {
    const url = 'postgres://u:p@db:5432/dnaapi';
    expect(resolveSecretEnv('DB_URL', url, cipher, PG)).toEqual({
      value: url,
      encrypted: false,
    });
    expect(resolveSecretEnv('DB_URL', url, noKey, PG).value).toBe(url);
  });

  it('decrypts ENC(...) values (encrypted=true)', () => {
    const url = 'redis://:p%40ss@127.0.0.1:6379/0';
    expect(
      resolveSecretEnv('REDIS_URL', cipher.encrypt(url), cipher, [
        'redis',
        'rediss',
      ]),
    ).toEqual({ value: url, encrypted: true });
  });

  it('fails with the variable name when the key is missing or wrong', () => {
    const enc = cipher.encrypt('postgres://u:p@db/dnaapi');
    expect(() => resolveSecretEnv('DB_URL', enc, noKey, PG)).toThrow(
      'DB_URL: CONFIG_ENCRYPTION_KEY is not set, cannot decrypt config value',
    );
    const other = ConfigCipher.fromKey(ConfigCipher.generateKey());
    expect(() => resolveSecretEnv('DB_URL', enc, other, PG)).toThrow(
      /^DB_URL: decryption failed/,
    );
  });

  it('rejects a decrypted value with the wrong scheme or not a URL, without echoing it', () => {
    const wrongScheme = cipher.encrypt('redis://secret@host:6379');
    expect(() => resolveSecretEnv('DB_URL', wrongScheme, cipher, PG)).toThrow(
      'DB_URL: scheme must be one of postgres, postgresql (got redis)',
    );
    const notUrl = cipher.encrypt('just-a-password');
    let message = '';
    try {
      resolveSecretEnv('DB_URL', notUrl, cipher, PG);
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toBe('DB_URL: decrypted value is not a valid URL');
    expect(message).not.toContain('just-a-password');
  });
});
