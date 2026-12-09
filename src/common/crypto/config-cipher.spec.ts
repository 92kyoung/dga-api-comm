import {
  ConfigCipher,
  ConfigCipherError,
  isEncryptedValue,
} from './config-cipher';

const KEY = ConfigCipher.generateKey();
const OTHER_KEY = ConfigCipher.generateKey();

describe('ConfigCipher', () => {
  describe('key', () => {
    it('is disabled when the key is empty or missing', () => {
      expect(ConfigCipher.fromKey(undefined).enabled).toBe(false);
      expect(ConfigCipher.fromKey('').enabled).toBe(false);
      expect(ConfigCipher.fromKey('   ').enabled).toBe(false);
      expect(ConfigCipher.fromEnv({}).enabled).toBe(false);
    });

    it('accepts a 32-byte base64 key (from env too)', () => {
      expect(ConfigCipher.fromKey(KEY).enabled).toBe(true);
      expect(
        ConfigCipher.fromEnv({ CONFIG_ENCRYPTION_KEY: ` ${KEY}\n` }).enabled,
      ).toBe(true);
    });

    it('rejects a key of the wrong length or encoding without echoing it', () => {
      const short = Buffer.alloc(16, 1).toString('base64');
      expect(() => ConfigCipher.fromKey(short)).toThrow(ConfigCipherError);
      expect(() => ConfigCipher.fromKey('not-a-key')).toThrow(
        /must be 32 bytes/,
      );
      try {
        ConfigCipher.fromKey('super-secret-but-wrong');
      } catch (err) {
        expect((err as Error).message).not.toContain('super-secret');
      }
    });
  });

  describe('encrypt / decrypt', () => {
    const cipher = ConfigCipher.fromKey(KEY);

    it('round-trips values including URLs, unicode and empty strings', () => {
      for (const plain of [
        'test-api-key',
        'postgres://dnaapp:p%40ss@127.0.0.1:5432/dnaapi?synchronize=true',
        '한글 비밀번호',
        '',
      ]) {
        const enc = cipher.encrypt(plain);
        expect(enc).toMatch(/^ENC\(v1:[A-Za-z0-9+/]+={0,2}\)$/);
        expect(enc).not.toContain(plain || 'never');
        expect(cipher.decrypt(enc)).toBe(plain);
      }
    });

    it('produces a different ciphertext each time (random iv)', () => {
      expect(cipher.encrypt('same')).not.toBe(cipher.encrypt('same'));
    });

    it('passes plaintext through unchanged', () => {
      expect(cipher.decrypt('redis://:pw@127.0.0.1:6379/0')).toBe(
        'redis://:pw@127.0.0.1:6379/0',
      );
      expect(ConfigCipher.fromKey(null).decrypt('plain')).toBe('plain');
    });

    it('tolerates surrounding whitespace', () => {
      const enc = cipher.encrypt('value');
      expect(cipher.decrypt(`  ${enc}\n`)).toBe('value');
    });

    it('fails with a wrong key', () => {
      const enc = cipher.encrypt('value');
      expect(() => ConfigCipher.fromKey(OTHER_KEY).decrypt(enc)).toThrow(
        /decryption failed/,
      );
    });

    it('fails when the value was tampered with', () => {
      const enc = cipher.encrypt('value');
      const payload = enc.slice('ENC(v1:'.length, -1);
      const raw = Buffer.from(payload, 'base64');
      raw[raw.length - 1] ^= 0xff;
      const tampered = `ENC(v1:${raw.toString('base64')})`;
      expect(() => cipher.decrypt(tampered)).toThrow(/decryption failed/);
    });

    it('fails on unknown version, bad base64 or too-short payload', () => {
      expect(() => cipher.decrypt('ENC(v2:AAAA)')).toThrow(/unsupported/);
      expect(() => cipher.decrypt('ENC(v1:***)')).toThrow(/unsupported/);
      expect(() => cipher.decrypt('ENC(plain-text)')).toThrow(/unsupported/);
      expect(() => cipher.decrypt('ENC(v1:AAAA)')).toThrow(/too short/);
    });

    it('refuses to encrypt or decrypt ENC values without a key', () => {
      const enc = cipher.encrypt('value');
      const disabled = ConfigCipher.fromKey(undefined);
      expect(() => disabled.decrypt(enc)).toThrow(
        /CONFIG_ENCRYPTION_KEY is not set/,
      );
      expect(() => disabled.encrypt('value')).toThrow(
        /CONFIG_ENCRYPTION_KEY is not set/,
      );
    });
  });

  describe('isEncryptedValue', () => {
    it('detects ENC(...) only', () => {
      expect(isEncryptedValue('ENC(v1:abc)')).toBe(true);
      expect(isEncryptedValue(' ENC(v1:abc) ')).toBe(true);
      expect(isEncryptedValue('ENC(')).toBe(false);
      expect(isEncryptedValue('postgres://x')).toBe(false);
      expect(isEncryptedValue(null)).toBe(false);
      expect(isEncryptedValue(42)).toBe(false);
    });
  });
});
