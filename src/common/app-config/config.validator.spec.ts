import { Logger } from '@nestjs/common';
import { ConfigCipher } from '../crypto/config-cipher';
import { validateConfigs } from './config.validator';
import {
  ConfigEffect,
  getConfigDefinition,
  isSecretConfigKey,
} from './config.definitions';

describe('validateConfigs', () => {
  let warnSpy: jest.SpyInstance;

  beforeEach(() => {
    warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
  });

  afterEach(() => {
    warnSpy.mockRestore();
  });

  it('applies .env schema defaults when nothing is stored', () => {
    const result = validateConfigs({});

    expect(result.ok).toBe(true);
    expect(result.values).toMatchObject({
      PORT: 4000,
      GLOBAL_PREFIX: 'v3/wallet',
      LOG_LEVEL: 'info',
      REDIS_KEY_PREFIX: 'wallet:',
      MPC_NODE_URL: 'http://127.0.0.1:9001',
      MPC_API_KEY: 'test-api-key',
      SINGLE_HSM_API_KEY: '',
      CIRCUIT_BREAKER_ENABLED: true,
      CIRCUIT_BREAKER_FAILURE_THRESHOLD: 20,
      CIRCUIT_BREAKER_VOLUME_THRESHOLD: 20,
      CIRCUIT_BREAKER_ERROR_THRESHOLD_PERCENT: 75,
      CIRCUIT_BREAKER_RESET_TIMEOUT_MS: 5000,
      HTTP_TIMEOUT_MS: 30000,
    });
  });

  it('keeps INTERNAL_API_KEY and optional signer URLs unset when empty', () => {
    const result = validateConfigs({
      INTERNAL_API_KEY: '',
      WEB3SIGNER_URL: null,
      WEB3SIGNER_URL_ETH: '   ',
    });

    expect(result.ok).toBe(true);
    expect(result.values).not.toHaveProperty('INTERNAL_API_KEY');
    expect(result.values).not.toHaveProperty('WEB3SIGNER_URL');
    expect(result.values).not.toHaveProperty('WEB3SIGNER_URL_ETH');
  });

  it('treats empty values as unset and falls back to defaults', () => {
    const result = validateConfigs({ PORT: '', LOG_LEVEL: '  ' });

    expect(result.ok).toBe(true);
    expect(result.values.PORT).toBe(4000);
    expect(result.values.LOG_LEVEL).toBe('info');
  });

  it('converts types (number, boolean) and trims whitespace', () => {
    const result = validateConfigs({
      PORT: ' 4100 ',
      CIRCUIT_BREAKER_ENABLED: 'FALSE',
      HTTP_TIMEOUT_MS: '10000',
    });

    expect(result.ok).toBe(true);
    expect(result.values.PORT).toBe(4100);
    expect(result.values.CIRCUIT_BREAKER_ENABLED).toBe(false);
    expect(result.values.HTTP_TIMEOUT_MS).toBe(10000);
  });

  it('collects every type error instead of stopping at the first', () => {
    const result = validateConfigs({
      PORT: 'abc',
      HTTP_TIMEOUT_MS: '1.5',
      CIRCUIT_BREAKER_ERROR_THRESHOLD_PERCENT: '150',
      LOG_LEVEL: 'trace',
      CIRCUIT_BREAKER_ENABLED: 'yes',
      MPC_NODE_URL: 'not-a-url',
      SINGLE_HSM_URL: 'ftp://hsm:21',
    });

    expect(result.ok).toBe(false);
    expect(result.errors.map((e) => e.key).sort()).toEqual(
      [
        'CIRCUIT_BREAKER_ENABLED',
        'CIRCUIT_BREAKER_ERROR_THRESHOLD_PERCENT',
        'HTTP_TIMEOUT_MS',
        'LOG_LEVEL',
        'MPC_NODE_URL',
        'PORT',
        'SINGLE_HSM_URL',
      ].sort(),
    );
    // 오류 난 키에는 기본값을 채우지 않는다 (호출자가 재로딩을 거부해야 하므로)
    expect(result.values).not.toHaveProperty('PORT');
  });

  it('rejects out-of-range PORT', () => {
    const result = validateConfigs({ PORT: '70000' });

    expect(result.ok).toBe(false);
    expect(result.errors[0]).toMatchObject({ key: 'PORT', value: '70000' });
  });

  it('ignores unknown keys with a warning', () => {
    const result = validateConfigs({ FOO_BAR: '1', NODE_ENV: 'production' });

    expect(result.ok).toBe(true);
    expect(result.ignoredKeys.sort()).toEqual(['FOO_BAR', 'NODE_ENV']);
    expect(result.values).not.toHaveProperty('FOO_BAR');
    expect(warnSpy).toHaveBeenCalledTimes(2);
  });

  it('accepts WEB3SIGNER_URL_<chainId> pattern and validates it as URL', () => {
    const ok = validateConfigs({
      WEB3SIGNER_URL_80002: 'http://10.0.0.1:9000',
    });
    expect(ok.ok).toBe(true);
    expect(ok.values.WEB3SIGNER_URL_80002).toBe('http://10.0.0.1:9000');

    const bad = validateConfigs({ WEB3SIGNER_URL_1337: 'nope' });
    expect(bad.ok).toBe(false);

    const notPattern = validateConfigs({ WEB3SIGNER_URL_ABC: 'http://x:1' });
    expect(notPattern.ignoredKeys).toEqual(['WEB3SIGNER_URL_ABC']);
  });
});

describe('validateConfigs (encrypted secrets)', () => {
  const cipher = ConfigCipher.fromKey(ConfigCipher.generateKey());

  it('decrypts ENC(...) secrets into values and reports them as encrypted', () => {
    const result = validateConfigs(
      {
        MPC_API_KEY: cipher.encrypt('real-mpc-key'),
        INTERNAL_API_KEY: ` ${cipher.encrypt('admin-key')} `,
        SINGLE_HSM_API_KEY: 'plain-hsm-key',
      },
      cipher,
    );

    expect(result.ok).toBe(true);
    expect(result.values.MPC_API_KEY).toBe('real-mpc-key');
    expect(result.values.INTERNAL_API_KEY).toBe('admin-key');
    // 평문도 계속 허용 (이행 기간)
    expect(result.values.SINGLE_HSM_API_KEY).toBe('plain-hsm-key');
    expect(result.encryptedKeys).toEqual(['INTERNAL_API_KEY', 'MPC_API_KEY']);
  });

  it('fails when the key is missing or wrong, with the value masked', () => {
    const enc = cipher.encrypt('real-mpc-key');

    const noKey = validateConfigs({ MPC_API_KEY: enc });
    expect(noKey.ok).toBe(false);
    expect(noKey.errors).toEqual([
      {
        key: 'MPC_API_KEY',
        value: '********',
        reason: 'CONFIG_ENCRYPTION_KEY is not set, cannot decrypt config value',
      },
    ]);
    // 오류 난 비밀값에는 기본값(test-api-key)을 채우지 않는다
    expect(noKey.values).not.toHaveProperty('MPC_API_KEY');

    const other = ConfigCipher.fromKey(ConfigCipher.generateKey());
    const wrongKey = validateConfigs({ MPC_API_KEY: enc }, other);
    expect(wrongKey.errors[0]).toMatchObject({
      key: 'MPC_API_KEY',
      value: '********',
    });
    expect(wrongKey.errors[0].reason).toMatch(/^decryption failed/);
  });

  it('rejects ENC(...) on non-secret keys', () => {
    const result = validateConfigs(
      { LOG_LEVEL: cipher.encrypt('debug') },
      cipher,
    );

    expect(result.ok).toBe(false);
    expect(result.errors[0]).toMatchObject({
      key: 'LOG_LEVEL',
      reason: 'encrypted value (ENC) is only allowed for secret keys',
    });
  });

  it('treats an encrypted empty value as unset', () => {
    const result = validateConfigs(
      { SINGLE_HSM_API_KEY: cipher.encrypt('') },
      cipher,
    );

    expect(result.ok).toBe(true);
    expect(result.values.SINGLE_HSM_API_KEY).toBe('');
  });
});

describe('config definitions', () => {
  it('marks secrets', () => {
    expect(isSecretConfigKey('INTERNAL_API_KEY')).toBe(true);
    expect(isSecretConfigKey('MPC_API_KEY')).toBe(true);
    expect(isSecretConfigKey('SINGLE_HSM_API_KEY')).toBe(true);
    expect(isSecretConfigKey('MPC_NODE_URL')).toBe(false);
  });

  it('classifies effects', () => {
    expect(getConfigDefinition('PORT')?.effect).toBe(
      ConfigEffect.RESTART_REQUIRED,
    );
    expect(getConfigDefinition('GLOBAL_PREFIX')?.effect).toBe(
      ConfigEffect.RESTART_REQUIRED,
    );
    expect(getConfigDefinition('LOG_LEVEL')?.effect).toBe(
      ConfigEffect.LOG_LEVEL,
    );
    expect(getConfigDefinition('HTTP_TIMEOUT_MS')?.effect).toBe(
      ConfigEffect.CIRCUIT_BREAKER,
    );
    expect(getConfigDefinition('MPC_NODE_URL')?.effect).toBe(
      ConfigEffect.KEY_ID_CACHE,
    );
    expect(getConfigDefinition('SINGLE_HSM_URL')?.effect).toBe(
      ConfigEffect.KEY_ID_CACHE,
    );
  });

  it('does not define DB/Redis connection keys or NODE_ENV', () => {
    for (const key of [
      'DB_URL',
      'REDIS_URL',
      'DB_HOST',
      'REDIS_HOST',
      'NODE_ENV',
    ]) {
      expect(getConfigDefinition(key)).toBeUndefined();
    }
  });
});
