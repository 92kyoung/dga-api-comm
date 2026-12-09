import { getKeyPolicy, maskData, maskPartial, maskText } from '../masking';

describe('getKeyPolicy', () => {
  it.each([
    'privateKey',
    'private_key',
    'gasPayerPrivateKey',
    'seed',
    'mnemonic',
    'keyShare',
    'apiKey',
    'x-api-key',
    'X-API-KEY',
    'Authorization',
    'password',
    'dbPassword',
    'REDIS_PASSWORD',
    'clientSecret',
  ])('%s → redact', (key) => expect(getKeyPolicy(key)).toBe('redact'));

  it.each([
    'signature',
    'txSignature',
    'signatures',
    'signedTx',
    'rawTransaction',
    'publicKey',
    'digest',
  ])('%s → mask', (key) => expect(getKeyPolicy(key)).toBe('mask'));

  it.each(['eoa', 'chainId', 'keyId', 'txHash', 'signerType', 'address'])(
    '%s → keep',
    (key) => expect(getKeyPolicy(key)).toBe('keep'),
  );
});

describe('maskPartial', () => {
  it('앞 10자 + 전체 길이', () => {
    expect(maskPartial('0x' + 'a'.repeat(130))).toBe('0xaaaaaaaa...(len=132)');
  });
  it('10자 이하 값은 전체를 가린다', () => {
    expect(maskPartial('0x1234')).toBe('[MASKED](len=6)');
  });
});

describe('maskData', () => {
  it('중첩 객체와 배열 내부까지 마스킹하고 원본은 변경하지 않는다', () => {
    const input = {
      chainId: 80002,
      txHash: '0x' + '1'.repeat(64),
      signature: '0x' + 'f'.repeat(130),
      config: {
        db: { password: 'pw', host: 'db' },
        signers: [
          {
            keyId: 'k1',
            privateKey: '0xabc',
            publicKey: '0x04' + 'e'.repeat(128),
          },
        ],
      },
    };
    const out = maskData(input) as typeof input;

    expect(out.chainId).toBe(80002);
    expect(out.txHash).toBe(input.txHash);
    expect(out.signature).toBe('0xffffffff...(len=132)');
    expect(out.config.db).toEqual({ password: '[REDACTED]', host: 'db' });
    expect(out.config.signers[0]).toEqual({
      keyId: 'k1',
      privateKey: '[REDACTED]',
      publicKey: '0x04eeeeee...(len=132)',
    });
    expect(input.config.db.password).toBe('pw');
  });

  it('마스킹 대상 필드가 객체이면 하위 문자열을 모두 부분 마스킹한다', () => {
    expect(maskData({ signedTx: { raw: '0x' + 'a'.repeat(20) } })).toEqual({
      signedTx: { raw: '0xaaaaaaaa...(len=22)' },
    });
  });

  it('순환 참조, Error, BigInt, Buffer 를 안전하게 처리한다', () => {
    const a: Record<string, unknown> = { name: 'a' };
    a.self = a;
    const out = maskData({
      a,
      err: new Error('failed password=1234'),
      amount: 10n ** 18n,
      buf: Buffer.from('secret'),
    }) as Record<string, any>;

    expect(out.a.self).toBe('[Circular]');
    expect(out.err).toEqual({
      name: 'Error',
      message: 'failed password=[REDACTED]',
    });
    expect(out.amount).toBe('1000000000000000000');
    expect(out.buf).toBe('[Binary len=6]');
  });
});

describe('maskText', () => {
  it('키-값 형태의 민감정보를 가린다', () => {
    expect(maskText('privateKey=0xabc apiKey: "k-1" password=\'p w\'')).toBe(
      'privateKey=[REDACTED] apiKey: "[REDACTED]" password=\'[REDACTED]\'',
    );
  });

  it('JSON 문자열과 이스케이프된 JSON 을 처리한다', () => {
    expect(maskText('{"mnemonic":"a b c","keyId":"k1"}')).toBe(
      '{"mnemonic":"[REDACTED]","keyId":"k1"}',
    );
    expect(maskText('{\\"x-api-key\\":\\"abc\\"}')).toBe(
      '{\\"x-api-key\\":\\"[REDACTED]\\"}',
    );
  });

  it('Bearer 토큰과 긴 hex 를 가린다', () => {
    expect(maskText('Authorization: Bearer abc.def')).not.toContain('abc.def');
    const sig = '0x' + 'a'.repeat(130);
    expect(maskText(`sig ${sig} end`)).toBe('sig 0xaaaaaaaa...(len=132) end');
  });

  it('공개 정보(tx hash 등)는 유지한다', () => {
    const txHash = '0x' + '1'.repeat(64);
    expect(maskText(`txHash=${txHash}`)).toBe(`txHash=${txHash}`);
  });

  it('단어 중간에 붙은 민감 필드명도 가린다', () => {
    expect(maskText('cfg gasPayerPrivateKey=0xdead x-api-key: k1')).toBe(
      'cfg gasPayerPrivateKey=[REDACTED] x-api-key: [REDACTED]',
    );
  });

  it('구분자 없는 긴 문자열도 선형 시간에 처리한다 (정규식 역추적 방지)', () => {
    // 수정 전에는 50KB 에 약 5초가 걸렸다 (길이의 제곱에 비례)
    const long = 'A'.repeat(200_000);
    const started = Date.now();
    expect(maskText(long)).toBe(long.slice(0, 10) + `...(len=${long.length})`);
    expect(Date.now() - started).toBeLessThan(500);
  });
});
