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
      GLOBAL_PREFIX: 'v3/dga-comm',
      LOG_LEVEL: 'info',
      LOG_DIR: 'logs',
      REDIS_KEY_PREFIX: 'dga_comm:',
      OTEL_TRACES_EXPORTER: 'none',
      OTEL_METRICS_EXPORTER: 'none',
      OTEL_LOGS_EXPORTER: 'none',
    });
    // 기본값이 없는 키는 미설정으로 남는다
    expect(result.values).not.toHaveProperty('OTEL_EXPORTER_OTLP_ENDPOINT');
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

  it('converts types (number, url, enum) and trims whitespace', () => {
    const result = validateConfigs({
      PORT: ' 4100 ',
      OTEL_EXPORTER_OTLP_ENDPOINT: ' http://otel-collector:4317 ',
      OTEL_TRACES_EXPORTER: ' otlp ',
    });

    expect(result.ok).toBe(true);
    expect(result.values.PORT).toBe(4100);
    expect(result.values.OTEL_EXPORTER_OTLP_ENDPOINT).toBe(
      'http://otel-collector:4317',
    );
    expect(result.values.OTEL_TRACES_EXPORTER).toBe('otlp');
  });

  it('collects every type error instead of stopping at the first', () => {
    const result = validateConfigs({
      PORT: 'abc',
      LOG_LEVEL: 'trace',
      OTEL_TRACES_EXPORTER: 'jaeger',
      WEB3SIGNER_URL: 'not-a-url',
      OTEL_EXPORTER_OTLP_ENDPOINT: 'ftp://collector:21',
    });

    expect(result.ok).toBe(false);
    expect(result.errors.map((e) => e.key).sort()).toEqual(
      [
        'LOG_LEVEL',
        'OTEL_EXPORTER_OTLP_ENDPOINT',
        'OTEL_TRACES_EXPORTER',
        'PORT',
        'WEB3SIGNER_URL',
      ].sort(),
    );
    // 오류 난 키에는 기본값을 채우지 않는다 (호출자가 재로딩을 거부해야 하므로)
    expect(result.values).not.toHaveProperty('PORT');
  });

  it('rejects non-integer PORT', () => {
    const result = validateConfigs({ PORT: '40.5' });

    expect(result.ok).toBe(false);
    expect(result.errors[0]).toMatchObject({ key: 'PORT', value: '40.5' });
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
      { INTERNAL_API_KEY: ` ${cipher.encrypt('admin-key')} ` },
      cipher,
    );

    expect(result.ok).toBe(true);
    expect(result.values.INTERNAL_API_KEY).toBe('admin-key');
    expect(result.encryptedKeys).toEqual(['INTERNAL_API_KEY']);

    // 평문도 계속 허용 (이행 기간)
    const plain = validateConfigs({ INTERNAL_API_KEY: 'plain-key' }, cipher);
    expect(plain.ok).toBe(true);
    expect(plain.values.INTERNAL_API_KEY).toBe('plain-key');
    expect(plain.encryptedKeys).toEqual([]);
  });

  it('fails when the key is missing or wrong, with the value masked', () => {
    const enc = cipher.encrypt('admin-key');

    const noKey = validateConfigs({ INTERNAL_API_KEY: enc });
    expect(noKey.ok).toBe(false);
    expect(noKey.errors).toEqual([
      {
        key: 'INTERNAL_API_KEY',
        value: '********',
        reason: 'CONFIG_ENCRYPTION_KEY is not set, cannot decrypt config value',
      },
    ]);
    // 오류 난 비밀값은 값을 채우지 않는다
    expect(noKey.values).not.toHaveProperty('INTERNAL_API_KEY');

    const other = ConfigCipher.fromKey(ConfigCipher.generateKey());
    const wrongKey = validateConfigs({ INTERNAL_API_KEY: enc }, other);
    expect(wrongKey.errors[0]).toMatchObject({
      key: 'INTERNAL_API_KEY',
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
      { INTERNAL_API_KEY: cipher.encrypt('') },
      cipher,
    );

    expect(result.ok).toBe(true);
    // INTERNAL_API_KEY 는 기본값이 없으므로 미설정으로 남는다
    expect(result.values).not.toHaveProperty('INTERNAL_API_KEY');
  });
});

describe('config definitions', () => {
  it('marks secrets', () => {
    expect(isSecretConfigKey('INTERNAL_API_KEY')).toBe(true);
    expect(isSecretConfigKey('WEB3SIGNER_URL')).toBe(false);
    expect(isSecretConfigKey('OTEL_EXPORTER_OTLP_ENDPOINT')).toBe(false);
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
    expect(getConfigDefinition('LOG_DIR')?.effect).toBe(
      ConfigEffect.RESTART_REQUIRED,
    );
    for (const key of [
      'OTEL_EXPORTER_OTLP_ENDPOINT',
      'OTEL_TRACES_EXPORTER',
      'OTEL_METRICS_EXPORTER',
      'OTEL_LOGS_EXPORTER',
    ]) {
      expect(getConfigDefinition(key)?.effect).toBe(ConfigEffect.OTEL);
    }
  });

  it('does not define DB/Redis connection keys or NODE_ENV', () => {
    for (const key of [
      'DB_HOST',
      'DB_PASSWORD',
      'REDIS_HOST',
      'REDIS_PASSWORD',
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
