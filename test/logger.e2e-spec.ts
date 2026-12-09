/**
 * 로거 e2e 테스트.
 *
 * 빌드된 앱(dist/main.js)을 실제 프로세스로 띄워서 검증한다.
 * OpenTelemetry 자동 계측(trace_id 생성·수신·전파)은 jest 안에서는 동작하지 않으므로,
 * 운영과 같은 방식(main.ts 첫 줄의 import './comm/logger/trace')으로 실행해야 확인할 수 있다.
 * (`pnpm test:e2e` 가 먼저 nest build 를 실행한다)
 */
import { type ChildProcess, spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import request from 'supertest';

type LogLine = Record<string, any>;

interface RunningApp {
  url: string;
  logDir: string;
  stop: () => Promise<void>;
}

const MAIN = path.join(__dirname, '..', 'dist', 'main.js');

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as net.AddressInfo;
      server.close(() => resolve(port));
    });
  });
}

/** dist/main.js 를 띄우고 /health 가 응답할 때까지 기다린다 */
async function startApp(env: Record<string, string> = {}): Promise<RunningApp> {
  const port = await freePort();
  const logDir = fs.mkdtempSync(path.join(os.tmpdir(), 'logs-'));
  const child: ChildProcess = spawn(process.execPath, [MAIN], {
    env: {
      ...process.env,
      PORT: String(port),
      SERVICE_NAME: 'e2e-service',
      NODE_ENV: 'test',
      LOG_LEVEL: 'info',
      LOG_DIR: logDir,
      NO_COLOR: '1',
      // Span 전송처가 없어도 되도록 닫힌 포트로 보낸다 (전송 실패는 무시됨)
      OTEL_EXPORTER_OTLP_ENDPOINT: 'http://127.0.0.1:1',
      ...env,
    },
    stdio: 'ignore',
  });
  const exited = new Promise<void>((resolve) =>
    child.once('exit', () => resolve()),
  );

  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; ; i++) {
    try {
      const res = await fetch(`${url}/health`);
      if (res.ok) break;
    } catch {
      // 아직 기동 중
    }
    if (i > 100) throw new Error('app did not start');
    await new Promise((r) => setTimeout(r, 100));
  }

  return {
    url,
    logDir,
    stop: async () => {
      child.kill();
      await exited;
      fs.rmSync(logDir, { recursive: true, force: true });
    },
  };
}

function readLog(logDir: string, prefix: 'error-' | 'application-'): LogLine[] {
  const file = fs.readdirSync(logDir).find((f) => f.startsWith(prefix));
  if (!file) return [];
  return fs
    .readFileSync(path.join(logDir, file), 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l) as LogLine);
}

/** 파일에 기록될 때까지 잠시 기다린다 */
const flush = () => new Promise((r) => setTimeout(r, 300));

const TRACE_ID = /^[0-9a-f]{32}$/;
const SPAN_ID = /^[0-9a-f]{16}$/;

describe('Logger (e2e)', () => {
  let app: RunningApp;

  beforeAll(async () => {
    app = await startApp();
  }, 30_000);

  afterAll(async () => {
    await app.stop();
  });

  const errorLog = () => readLog(app.logDir, 'error-');
  const appLog = () => readLog(app.logDir, 'application-');

  describe('TraceId (OpenTelemetry)', () => {
    it('수신한 traceparent 의 traceId 를 유지하고 하위 서비스로 전파한다', async () => {
      const traceId = '4bf92f3577b34da6a3ce929d0e0e4736';
      const res = await request(app.url)
        .get('/demo/chain')
        .set('traceparent', `00-${traceId}-00f067aa0ba902b7-01`)
        .expect(200);

      expect(res.headers['x-trace-id']).toBe(traceId);
      expect(res.body).toEqual({
        traceId,
        downstream: { receivedTraceId: traceId, currentTraceId: traceId },
      });
    });

    it('traceparent 가 없으면 새 traceId 를 만들어 응답 헤더로 돌려준다', async () => {
      const res = await request(app.url).get('/demo/downstream').expect(200);
      expect(res.headers['x-trace-id']).toMatch(TRACE_ID);
    });

    it('수신한 x-trace-id 는 사용하지 않는다', async () => {
      const res = await request(app.url)
        .get('/demo/downstream')
        .set('x-trace-id', 'client-req-0001')
        .expect(200);
      expect(res.headers['x-trace-id']).toMatch(TRACE_ID);
    });
  });

  describe('예외 로그 + 공통 에러 응답', () => {
    it('5xx 는 Error Log 에 stack 과 함께 마스킹되어 한 번만 기록된다', async () => {
      const res = await request(app.url).get('/demo/error').expect(500);
      const traceId = res.headers['x-trace-id'];
      expect(traceId).toMatch(TRACE_ID);
      expect(res.body).toMatchObject({
        success: false,
        error: { code: 'INTERNAL_SERVER_ERROR', details: null },
      });

      await flush();
      const entries = errorLog().filter((l) => l.trace_id === traceId);
      expect(entries).toHaveLength(1);
      const entry = entries[0];
      expect(entry).toMatchObject({
        level: 'error',
        context: 'ExceptionFilter',
        message: 'Unhandled exception',
        http: { method: 'GET', path: '/demo/error', status_code: 500 },
      });
      expect(entry.span_id).toMatch(SPAN_ID);
      expect(entry.http.remote_ip).toBe('127.0.0.1');
      expect(typeof entry.http.duration_ms).toBe('number');
      expect(entry.stack).toContain('privateKey=[REDACTED]');
      expect(JSON.stringify(entry)).not.toMatch(
        /deadbeef|sk-live-123|abc\.def\.ghi/,
      );
    });

    it('4xx 는 ERROR 로 기록하되 stack 은 생략한다', async () => {
      const res = await request(app.url)
        .post('/demo/sign')
        .send({})
        .expect(400);
      expect(res.body).toEqual({
        success: false,
        error: {
          code: 'Bad Request',
          message: 'keyId is required',
          details: null,
        },
        timestamp: expect.any(String),
      });

      await flush();
      const entry = errorLog().find(
        (l) => l.trace_id === res.headers['x-trace-id'],
      );
      expect(entry).toMatchObject({
        level: 'error',
        message: 'HTTP request failed',
        data: { reason: 'keyId is required' },
        http: { method: 'POST', path: '/demo/sign', status_code: 400 },
      });
      expect(entry?.stack).toBeUndefined();
    });

    it('잘못된 JSON Body 는 400 으로 응답하고 4xx 로 기록한다', async () => {
      const res = await request(app.url)
        .post('/demo/sign')
        .set('content-type', 'application/json')
        .send('{"keyId":')
        .expect(400);
      expect(res.body).toMatchObject({
        success: false,
        error: { code: 'Bad Request' },
      });

      await flush();
      const entry = errorLog().find(
        (l) => l.trace_id === res.headers['x-trace-id'],
      );
      expect(entry).toMatchObject({
        level: 'error',
        message: 'HTTP request failed',
        http: { method: 'POST', path: '/demo/sign', status_code: 400 },
      });
      expect(entry?.stack).toBeUndefined();
    });
  });

  describe('요청 요약 로그', () => {
    it('http 필드에 query 를 마스킹하여 기록하고 Body 는 기록하지 않는다', async () => {
      const res = await request(app.url)
        .get('/demo/downstream?page=1&apiKey=sk-live-999')
        .expect(200);

      await flush();
      const entry = appLog().find(
        (l) =>
          l.trace_id === res.headers['x-trace-id'] &&
          l.context === 'HttpLogger',
      );
      expect(entry).toMatchObject({
        level: 'info',
        message: 'HTTP request completed',
        http: {
          remote_ip: '127.0.0.1',
          method: 'GET',
          path: '/demo/downstream',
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
  });
});
