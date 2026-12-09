import { maskUrlCredentials, parseDbUrl } from './connection-url.util';

describe('parseDbUrl', () => {
  it('defaults synchronize to false when no query (production)', () => {
    expect(parseDbUrl('postgres://user:pass@db:5432/dnaapi')).toEqual({
      url: 'postgres://user:pass@db:5432/dnaapi',
      synchronize: false,
    });
  });

  it('enables synchronize with ?synchronize=true and strips it from url', () => {
    expect(
      parseDbUrl('postgres://user:pass@127.0.0.1:5432/dnaapi?synchronize=true'),
    ).toEqual({
      url: 'postgres://user:pass@127.0.0.1:5432/dnaapi',
      synchronize: true,
    });
  });

  it('accepts ?synchronize=false explicitly', () => {
    const result = parseDbUrl('postgres://u:p@h:5432/db?synchronize=false');
    expect(result.synchronize).toBe(false);
    expect(result.url).toBe('postgres://u:p@h:5432/db');
  });

  it('keeps other query params', () => {
    const result = parseDbUrl(
      'postgres://u:p@h:5432/db?sslmode=require&synchronize=true',
    );
    expect(result).toEqual({
      url: 'postgres://u:p@h:5432/db?sslmode=require',
      synchronize: true,
    });
  });

  it('preserves percent-encoded passwords', () => {
    const result = parseDbUrl('postgres://u:p%40ss%3Aw0rd@h:5432/db');
    expect(result.url).toBe('postgres://u:p%40ss%3Aw0rd@h:5432/db');
  });

  it('accepts postgresql:// scheme', () => {
    expect(parseDbUrl('postgresql://u:p@h/db').url).toBe(
      'postgresql://u:p@h/db',
    );
  });

  it('rejects invalid synchronize values', () => {
    expect(() => parseDbUrl('postgres://u:p@h/db?synchronize=yes')).toThrow(
      /synchronize/,
    );
  });

  it('rejects non-postgres or malformed urls', () => {
    expect(() => parseDbUrl('mysql://u:p@h/db')).toThrow(/postgres/);
    expect(() => parseDbUrl('not a url')).toThrow(/valid URL/);
  });
});

describe('maskUrlCredentials', () => {
  it('masks password only', () => {
    expect(maskUrlCredentials('postgres://user:secret@h:5432/db')).toBe(
      'postgres://user:****@h:5432/db',
    );
    expect(maskUrlCredentials('redis://:secret@h:6379/0')).toBe(
      'redis://:****@h:6379/0',
    );
  });

  it('leaves urls without password unchanged', () => {
    expect(maskUrlCredentials('redis://h:6379')).toBe('redis://h:6379');
  });

  it('fully masks unparsable input', () => {
    expect(maskUrlCredentials('garbage')).toBe('****');
  });
});
