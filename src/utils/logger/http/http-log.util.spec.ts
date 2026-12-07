import type { Request } from 'express';
import { loadLoggerConfig, parseHttpExclude } from '../logger.config';
import { buildHttpLogInfo, markRequestStart } from './http-log.util';

const fakeReq = (query: Record<string, unknown> = {}): Request =>
  ({
    ip: '::ffff:192.168.0.10',
    method: 'POST',
    originalUrl: '/api/v1/keys?page=1',
    query,
  }) as unknown as Request;

describe('parseHttpExclude', () => {
  it.each([undefined, '', '   ', ' , ,'])(
    '미설정·빈 값(%p)이면 제외 없음',
    (raw) => {
      expect(parseHttpExclude(raw)).toEqual({ exclude: [], unknown: [] });
    },
  );

  it('쉼표 구분, 대소문자·공백 무시, 중복 제거', () => {
    expect(parseHttpExclude(' remote_ip , QUERY,query ')).toEqual({
      exclude: ['remote_ip', 'query'],
      unknown: [],
    });
  });

  it('알 수 없는 필드명은 unknown 으로 분리', () => {
    expect(parseHttpExclude('remote_ip,foo')).toEqual({
      exclude: ['remote_ip'],
      unknown: ['foo'],
    });
  });
});

describe('loadLoggerConfig - LOG_HTTP_EXCLUDE', () => {
  it('환경변수가 없으면 httpExclude 는 빈 배열', () => {
    const config = loadLoggerConfig({});
    expect(config.httpExclude).toEqual([]);
    expect(config.httpExcludeUnknown).toBeUndefined();
  });

  it('빈 값이면 httpExclude 는 빈 배열', () => {
    expect(loadLoggerConfig({ LOG_HTTP_EXCLUDE: '' }).httpExclude).toEqual([]);
  });

  it('알 수 없는 필드는 httpExcludeUnknown 에 기록', () => {
    const config = loadLoggerConfig({ LOG_HTTP_EXCLUDE: 'query,ip' });
    expect(config.httpExclude).toEqual(['query']);
    expect(config.httpExcludeUnknown).toEqual(['ip']);
  });
});

describe('buildHttpLogInfo', () => {
  it('제외가 없으면 전체 필드를 Schema 순서대로 기록', () => {
    const req = fakeReq({ page: '1' });
    markRequestStart(req);
    const http = buildHttpLogInfo(req, 201, []);

    expect(Object.keys(http)).toEqual([
      'remote_ip',
      'method',
      'path',
      'query',
      'status_code',
      'duration_ms',
    ]);
    expect(http).toMatchObject({
      remote_ip: '192.168.0.10',
      method: 'POST',
      path: '/api/v1/keys',
      query: { page: '1' },
      status_code: 201,
    });
  });

  it('query 가 비어 있으면 생략', () => {
    expect(buildHttpLogInfo(fakeReq(), 200, [])).not.toHaveProperty('query');
  });

  it('제외 필드는 기록하지 않음', () => {
    const http = buildHttpLogInfo(fakeReq({ page: '1' }), 200, [
      'remote_ip',
      'query',
    ]);
    expect(Object.keys(http)).toEqual([
      'method',
      'path',
      'status_code',
      'duration_ms',
    ]);
  });

  it('전부 제외하면 빈 객체', () => {
    expect(
      buildHttpLogInfo(fakeReq(), 200, [
        'remote_ip',
        'method',
        'path',
        'query',
        'status_code',
        'duration_ms',
      ]),
    ).toEqual({});
  });
});
