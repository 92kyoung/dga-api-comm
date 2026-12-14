import { SECRET_MASK } from '../app-config/config.definitions';
import {
  getKeyPolicy,
  maskData,
  maskPartial,
  maskText,
  MASK_MAX_DEPTH,
  toErrorField,
} from './log-masking';
import {
  DEFAULT_LOG_POLICY,
  resolveLogPolicy,
  setLogPolicy,
} from './log-policy';

const MASK = DEFAULT_LOG_POLICY.masking.mask;
const LONG_HEX = `0x${'ab'.repeat(65)}`; // 132자 (서명 길이)
const TX_HASH = `0x${'cd'.repeat(32)}`; // 66자

describe('log-masking', () => {
  afterEach(() => setLogPolicy(DEFAULT_LOG_POLICY));

  it('uses the same mask string as app_configs secrets', () => {
    expect(MASK).toBe(SECRET_MASK);
  });

  describe('getKeyPolicy', () => {
    it.each([
      'privateKey',
      'private_key',
      'PRIVATE-KEY',
      'x-api-key',
      'Authorization',
      'dbPassword',
      'mnemonic',
      'keyShare',
    ])('redacts %s', (key) => expect(getKeyPolicy(key)).toBe('redact'));

    it.each(['signature', 'signatures', 'signedTx', 'publicKey', 'digest'])(
      'partially masks %s',
      (key) => expect(getKeyPolicy(key)).toBe('mask'),
    );

    it.each(['address', 'chainId', 'txHash', 'nonce'])('keeps %s', (key) =>
      expect(getKeyPolicy(key)).toBe('keep'),
    );
  });

  describe('maskPartial', () => {
    it('keeps the first 10 characters and the length', () => {
      expect(maskPartial(LONG_HEX)).toBe(`${LONG_HEX.slice(0, 10)}...(len=132)`);
    });

    it('hides short values completely', () => {
      expect(maskPartial('abc123')).toBe('[MASKED](len=6)');
    });
  });

  describe('maskData', () => {
    it('redacts and partially masks by field name, keeping other fields', () => {
      expect(
        maskData({
          address: '0xabc',
          privateKey: '0xdeadbeef',
          signature: LONG_HEX,
        }),
      ).toEqual({
        address: '0xabc',
        privateKey: MASK,
        signature: `${LONG_HEX.slice(0, 10)}...(len=132)`,
      });
    });

    it('masks nested objects and arrays', () => {
      expect(
        maskData({ req: { headers: { authorization: 'Bearer x' } }, list: [{ password: 'p' }] }),
      ).toEqual({
        req: { headers: { authorization: MASK } },
        list: [{ password: MASK }],
      });
    });

    it('partially masks everything under a partial-mask field', () => {
      expect(maskData({ signature: { r: LONG_HEX, v: 'short' } })).toEqual({
        signature: {
          r: `${LONG_HEX.slice(0, 10)}...(len=132)`,
          v: '[MASKED](len=5)',
        },
      });
    });

    it('does not change the original object', () => {
      const original = { password: 'p' };
      maskData(original);
      expect(original).toEqual({ password: 'p' });
    });

    it('handles circular references and max depth', () => {
      const circular: Record<string, unknown> = { a: 1 };
      circular.self = circular;
      expect(maskData(circular)).toEqual({ a: 1, self: '[Circular]' });

      let deep: Record<string, unknown> = { v: 1 };
      for (let i = 0; i < MASK_MAX_DEPTH + 1; i++) deep = { child: deep };
      expect(JSON.stringify(maskData(deep))).toContain('[MaxDepth]');
    });

    it('converts bigint, Date, Map and binary values', () => {
      expect(
        maskData({
          amount: 10n,
          at: new Date('2026-01-01T00:00:00Z'),
          map: new Map([['apiKey', 'k']]),
          buf: Buffer.from('abc'),
        }),
      ).toEqual({
        amount: '10',
        at: '2026-01-01T00:00:00.000Z',
        map: { apiKey: MASK },
        buf: '[Binary len=3]',
      });
    });

    it('serializes an Error in data and masks its message', () => {
      const err = Object.assign(new Error('password=hunter2'), { code: 'E1' });
      expect(maskData({ err })).toEqual({
        err: { name: 'Error', message: `password=${MASK}`, code: 'E1' },
      });
    });

    it('follows the active policy (keywords added by the service)', () => {
      expect(maskData({ ssn: '123' })).toEqual({ ssn: '123' });
      setLogPolicy(
        resolveLogPolicy({ masking: { redactKeywords: { add: ['ssn'] } } }),
      );
      expect(maskData({ ssn: '123' })).toEqual({ ssn: MASK });
    });
  });

  describe('maskText', () => {
    it.each([
      [
        'connect failed: postgres://user:p%40ss@db:5432/dnaapi',
        `connect failed: postgres://user:${MASK}@db:5432/dnaapi`,
      ],
      [
        'Redis error (redis://:secret@127.0.0.1:6379/0)',
        `Redis error (redis://:${MASK}@127.0.0.1:6379/0)`,
      ],
      ['token Bearer abc.def-123', `token Bearer ${MASK}`],
      ['privateKey=0xdeadbeef next', `privateKey=${MASK} next`],
      ['password: hunter2', `password: ${MASK}`],
      ['{"apiKey":"abc","chainId":1}', `{"apiKey":"${MASK}","chainId":1}`],
      [`{\\"apiKey\\":\\"abc\\"}`, `{\\"apiKey\\":\\"${MASK}\\"}`],
      [`sig ${LONG_HEX}`, `sig ${LONG_HEX.slice(0, 10)}...(len=132)`],
    ])('masks %s', (input, expected) => {
      expect(maskText(input)).toBe(expected);
    });

    it.each([
      'http://single-hsm-kms-http.app.svc.cluster.local:3100/keys',
      'redis://127.0.0.1:6379/0',
      'mailto:user@example.com',
      `tx ${TX_HASH} submitted`,
    ])('leaves %s unchanged', (input) => {
      expect(maskText(input)).toBe(input);
    });
  });

  describe('toErrorField', () => {
    it('builds type/message/code and masks the message', () => {
      const err = Object.assign(new Error('apiKey=abc'), {
        name: 'AxiosError',
        code: 'ECONNREFUSED',
      });
      expect(toErrorField(err, false)).toEqual({
        type: 'AxiosError',
        message: `apiKey=${MASK}`,
        code: 'ECONNREFUSED',
      });
    });

    it('includes a masked stack only when asked', () => {
      const err = new Error('boom password=x');
      expect(toErrorField(err, false)).not.toHaveProperty('stack');
      expect(toErrorField(err, true).stack).toContain(`password=${MASK}`);
    });

    it('does not dump non-Error objects', () => {
      expect(toErrorField({ response: { secret: 'x' } })).toEqual({
        type: 'Object',
        message: '[non-error value thrown]',
      });
      expect(toErrorField('oops')).toEqual({ type: 'string', message: 'oops' });
    });
  });
});
