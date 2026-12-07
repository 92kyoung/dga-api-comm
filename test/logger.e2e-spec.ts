import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import {
  closeLogger,
  initLogger,
  loadLoggerConfig,
  NestLoggerAdapter,
} from '../src/utils/logger';

describe('Logger (e2e)', () => {
  let app: INestApplication;
  let logDir: string;

  beforeAll(async () => {
    logDir = fs.mkdtempSync(path.join(os.tmpdir(), 'logs-'));
    process.env.NO_COLOR = '1';
    initLogger(
      loadLoggerConfig({
        SERVICE_NAME: 'e2e-service',
        NODE_ENV: 'test',
        LOG_LEVEL: 'error', // 콘솔 노이즈 최소화 (Error Log 검증용)
        LOG_DIR: logDir,
      }),
    );
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .setLogger(new NestLoggerAdapter())
      .compile();
    app = moduleRef.createNestApplication();
    await app.listen(0, '127.0.0.1');
  });

  afterAll(async () => {
    await app.close();
    await closeLogger();
    fs.rmSync(logDir, { recursive: true, force: true });
  });

  const readLog = (prefix: 'error-' | 'application-') => {
    const file = fs.readdirSync(logDir).find((f) => f.startsWith(prefix));
    if (!file) return [];
    return fs
      .readFileSync(path.join(logDir, file), 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as Record<string, any>);
  };
  const readErrorLog = () => readLog('error-');

  it('수신한 traceparent 의 traceId 를 유지하고 하위 서비스로 전파한다', async () => {
    const traceId = '4bf92f3577b34da6a3ce929d0e0e4736';
    const res = await request(app.getHttpServer())
      .get('/demo/chain')
      .set('traceparent', `00-${traceId}-00f067aa0ba902b7-01`)
      .expect(200);

    expect(res.headers['x-trace-id']).toBe(traceId);
    expect(res.body).toEqual({
      traceId,
      downstream: { receivedTraceId: traceId, currentTraceId: traceId },
    });
  });

  it('TraceId 가 없으면 생성하여 응답 헤더로 돌려준다', async () => {
    const res = await request(app.getHttpServer()).get('/health').expect(200);
    expect(res.headers['x-trace-id']).toMatch(/^[0-9a-f]{32}$/);
  });

  it('수신한 x-trace-id 는 사용하지 않고 새 traceId 를 생성한다', async () => {
    const res = await request(app.getHttpServer())
      .get('/health')
      .set('x-trace-id', 'client-req-0001')
      .expect(200);
    expect(res.headers['x-trace-id']).not.toBe('client-req-0001');
    expect(res.headers['x-trace-id']).toMatch(/^[0-9a-f]{32}$/);
  });

  it('5xx 예외는 Error Log 에 stack 과 함께 마스킹되어 기록된다', async () => {
    const res = await request(app.getHttpServer())
      .get('/demo/error')
      .expect(500);
    const traceId = res.headers['x-trace-id'];
    expect(traceId).toMatch(/^[0-9a-f]{32}$/);
    // 응답 Body 는 Nest 기본 형식 그대로 (로그 모듈이 변경하지 않음)
    expect(res.body).toEqual({
      statusCode: 500,
      message: 'Internal server error',
    });

    await new Promise((r) => setTimeout(r, 200)); // 파일 flush 대기
    const entries = readErrorLog().filter((l) => l.trace_id === traceId);
    // Nest 기본 'ExceptionsHandler' 로그와 중복 기록되지 않는다
    expect(entries).toHaveLength(1);
    const entry = entries[0];
    expect(entry).toMatchObject({
      level: 'error',
      context: 'ExceptionFilter',
      message: 'Unhandled exception',
      http: { method: 'GET', path: '/demo/error', status_code: 500 },
    });
    expect(entry?.span_id).toMatch(/^[0-9a-f]{16}$/);
    expect(entry?.http.remote_ip).toBe('127.0.0.1');
    expect(typeof entry?.http.duration_ms).toBe('number');
    expect(entry?.stack).toContain('privateKey=[REDACTED]');
    expect(JSON.stringify(entry)).not.toMatch(
      /deadbeef|sk-live-123|abc\.def\.ghi/,
    );
  });

  it('4xx 는 ERROR 로 기록하되 stack 은 생략한다', async () => {
    const res = await request(app.getHttpServer())
      .post('/demo/sign')
      .send({})
      .expect(400);
    const traceId = res.headers['x-trace-id'];
    expect(res.body).toEqual({
      statusCode: 400,
      message: 'keyId is required',
      error: 'Bad Request',
    });

    await new Promise((r) => setTimeout(r, 200));
    const entry = readErrorLog().find((l) => l.trace_id === traceId);
    expect(entry).toMatchObject({
      level: 'error',
      message: 'HTTP request failed',
      data: { reason: 'keyId is required' },
      http: { method: 'POST', path: '/demo/sign', status_code: 400 },
    });
    expect(entry?.stack).toBeUndefined();
  });

  it('잘못된 JSON Body(body-parser 에러)는 400 으로 응답하고 4xx 로 기록한다', async () => {
    const res = await request(app.getHttpServer())
      .post('/demo/sign')
      .set('content-type', 'application/json')
      .send('{"keyId":')
      .expect(400);
    const traceId = res.headers['x-trace-id'];
    expect(res.body.statusCode).toBe(400);

    await new Promise((r) => setTimeout(r, 200));
    const entry = readErrorLog().find((l) => l.trace_id === traceId);
    expect(entry).toMatchObject({
      level: 'error',
      message: 'HTTP request failed',
      http: { method: 'POST', path: '/demo/sign', status_code: 400 },
    });
    expect(entry?.stack).toBeUndefined();
  });

  it('요청 완료 로그의 http 필드에 query 를 마스킹하여 기록하고 Body 는 기록하지 않는다', async () => {
    initLogger(
      loadLoggerConfig({
        SERVICE_NAME: 'e2e-service',
        NODE_ENV: 'test',
        LOG_LEVEL: 'info',
        LOG_DIR: logDir,
      }),
    );
    const res = await request(app.getHttpServer())
      .get('/health?page=1&apiKey=sk-live-999')
      .expect(200);
    const traceId = res.headers['x-trace-id'];

    await new Promise((r) => setTimeout(r, 200));
    const entry = readLog('application-').find(
      (l) => l.trace_id === traceId && l.context === 'HttpLogger',
    );
    expect(entry).toMatchObject({
      level: 'info',
      message: 'HTTP request completed',
      http: {
        remote_ip: '127.0.0.1',
        method: 'GET',
        path: '/health',
        query: { page: '1', apiKey: '[REDACTED]' },
        status_code: 200,
      },
    });
    expect(Object.keys(entry?.http ?? {})).toEqual([
      'remote_ip',
      'method',
      'path',
      'query',
      'status_code',
      'duration_ms',
    ]);
    expect(entry?.data).toBeUndefined();
  });

  it('LOG_HTTP_EXCLUDE 에 지정한 하위 필드는 http 필드에 기록하지 않는다', async () => {
    initLogger(
      loadLoggerConfig({
        SERVICE_NAME: 'e2e-service',
        NODE_ENV: 'test',
        LOG_LEVEL: 'info',
        LOG_DIR: logDir,
        LOG_HTTP_EXCLUDE: 'remote_ip, QUERY',
      }),
    );
    try {
      const ok = await request(app.getHttpServer())
        .get('/health?page=1')
        .expect(200);
      const failed = await request(app.getHttpServer())
        .post('/demo/sign')
        .send({})
        .expect(400);

      await new Promise((r) => setTimeout(r, 200));
      const completed = readLog('application-').find(
        (l) =>
          l.trace_id === ok.headers['x-trace-id'] && l.context === 'HttpLogger',
      );
      expect(Object.keys(completed?.http ?? {})).toEqual([
        'method',
        'path',
        'status_code',
        'duration_ms',
      ]);

      // ExceptionFilter 경로도 같은 설정을 따른다
      const error = readErrorLog().find(
        (l) => l.trace_id === failed.headers['x-trace-id'],
      );
      expect(error?.http).toMatchObject({
        method: 'POST',
        path: '/demo/sign',
        status_code: 400,
      });
      expect(error?.http).not.toHaveProperty('remote_ip');
    } finally {
      // 이후 테스트에 영향 없도록 제외 설정 원복
      initLogger(
        loadLoggerConfig({
          SERVICE_NAME: 'e2e-service',
          NODE_ENV: 'test',
          LOG_LEVEL: 'info',
          LOG_DIR: logDir,
        }),
      );
    }
  });
});
