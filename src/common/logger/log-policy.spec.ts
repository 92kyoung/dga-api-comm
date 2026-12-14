import {
  DEFAULT_LOG_POLICY,
  ERROR_LOG_FIELDS,
  HTTP_LOG_FIELDS,
  isHealthCheckPath,
  isLogExcludedPath,
  resolveLogPolicy,
  setLogPolicy,
} from './log-policy';

describe('log-policy', () => {
  afterEach(() => setLogPolicy(DEFAULT_LOG_POLICY));

  describe('resolveLogPolicy', () => {
    it('returns the defaults when no policy is given', () => {
      expect(resolveLogPolicy()).toEqual(DEFAULT_LOG_POLICY);
    });

    it('adds redact keywords without removing the base list', () => {
      const { masking } = resolveLogPolicy({
        masking: { redactKeywords: { add: ['ssn'] } },
      });
      expect(masking.redactKeywords).toEqual(
        expect.arrayContaining([
          ...DEFAULT_LOG_POLICY.masking.redactKeywords,
          'ssn',
        ]),
      );
    });

    it('removes duplicates by normalized key (private_key = privateKey)', () => {
      const { masking } = resolveLogPolicy({
        masking: { redactKeywords: { add: ['private_key', 'PASSWORD'] } },
      });
      expect(masking.redactKeywords).toEqual(
        DEFAULT_LOG_POLICY.masking.redactKeywords,
      );
    });

    it('adds and removes partial keywords', () => {
      const { masking } = resolveLogPolicy({
        masking: {
          partialKeywords: { add: ['txHash'], remove: ['digest'] },
        },
      });
      expect(masking.partialKeywords).toContain('txHash');
      expect(masking.partialKeywords).not.toContain('digest');
    });

    it('moves partialToRedact keywords from partial to redact', () => {
      const { masking } = resolveLogPolicy({
        masking: { partialToRedact: ['signature'] },
      });
      expect(masking.redactKeywords).toContain('signature');
      expect(masking.partialKeywords).not.toContain('signature');
    });

    it('drops the http fields listed in excludeFields', () => {
      const { http } = resolveLogPolicy({
        http: { excludeFields: ['remote_ip', 'query'] },
      });
      expect(http.fields).toEqual(
        HTTP_LOG_FIELDS.filter((f) => f !== 'remote_ip' && f !== 'query'),
      );
    });

    it('records every error field by default and drops the ones in excludeFields', () => {
      expect(resolveLogPolicy().error.fields).toEqual(ERROR_LOG_FIELDS);
      expect(
        resolveLogPolicy({ error: { excludeFields: ['stack'] } }).error.fields,
      ).toEqual(['type', 'message', 'code']);
    });

    it('overrides only the retention values given', () => {
      const { retention } = resolveLogPolicy({
        retention: { applicationDays: 7 },
      });
      expect(retention).toEqual({ applicationDays: 7, errorDays: 30 });
    });

    it.each([
      [{ masking: { visibleLength: -1 } }, /visibleLength/],
      [{ masking: { visibleLength: 1.5 } }, /visibleLength/],
      [{ masking: { mask: '' } }, /mask must not be empty/],
      [{ retention: { applicationDays: 0 } }, /retention.applicationDays/],
      [{ retention: { errorDays: 2.5 } }, /retention.errorDays/],
      [
        { http: { excludeFields: ['ip' as never] } },
        /http.excludeFields has unknown field\(s\): ip/,
      ],
      [
        { error: { excludeFields: ['cause' as never] } },
        /error.excludeFields has unknown field\(s\): cause/,
      ],
    ])('rejects an invalid policy %j', (policy, message) => {
      expect(() => resolveLogPolicy(policy)).toThrow(message);
    });
  });

  describe('isHealthCheckPath', () => {
    it.each(['/health', '/v3/wallet/health', '/health/', '/health?x=1'])(
      'treats %s as a health check',
      (url) => expect(isHealthCheckPath(url)).toBe(true),
    );

    it.each(['/healthy', '/health/db', '/v3/wallet/accounts', undefined])(
      'does not treat %s as a health check',
      (url) => expect(isHealthCheckPath(url)).toBe(false),
    );
  });

  describe('isLogExcludedPath', () => {
    it('excludes nothing by default', () => {
      expect(isLogExcludedPath('/health')).toBe(false);
    });

    it('matches the path itself and its sub-paths, ignoring the query string', () => {
      setLogPolicy(
        resolveLogPolicy({ http: { excludePaths: ['/health', '/metrics/'] } }),
      );
      expect(isLogExcludedPath('/health')).toBe(true);
      expect(isLogExcludedPath('/health/db?x=1')).toBe(true);
      expect(isLogExcludedPath('/metrics')).toBe(false);
      expect(isLogExcludedPath('/metrics/cpu')).toBe(true);
      expect(isLogExcludedPath('/healthy')).toBe(false);
    });
  });
});
