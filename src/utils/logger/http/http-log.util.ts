import type { Request } from 'express';

/** 로그 Schema 의 `http` 필드 */
export interface HttpLogInfo {
  /** 요청을 보낸 클라이언트 IP (프록시 뒤라면 app.set('trust proxy', ...) 설정 필요) */
  remote_ip: string;
  method: string;
  /** 요청 URI 경로 (쿼리스트링 제외) */
  path: string;
  /** Query Parameter. 없으면 생략 */
  query?: Record<string, unknown>;
  status_code: number;
  /** 요청 수신부터 로그 시점까지의 처리 시간 (ms, 정수) */
  duration_ms: number;
}

const startTimes = new WeakMap<Request, bigint>();

/** 요청 처리 시작 시각 기록 (HttpLoggerMiddleware 에서 호출) */
export function markRequestStart(req: Request): void {
  if (!startTimes.has(req)) startTimes.set(req, process.hrtime.bigint());
}

function remoteIp(req: Request): string {
  const ip = req.ip ?? req.socket?.remoteAddress ?? '';
  // IPv4-mapped IPv6 (::ffff:192.168.0.10) → 192.168.0.10
  return ip.startsWith('::ffff:') ? ip.slice(7) : ip;
}

export function buildHttpLogInfo(
  req: Request,
  statusCode: number,
): HttpLogInfo {
  const start = startTimes.get(req);
  const http: HttpLogInfo = {
    remote_ip: remoteIp(req),
    method: req.method,
    path: req.originalUrl.split('?')[0],
    status_code: statusCode,
    duration_ms:
      start === undefined
        ? 0
        : Math.round(Number(process.hrtime.bigint() - start) / 1e6),
  };
  const query = req.query as Record<string, unknown> | undefined;
  if (query && typeof query === 'object' && Object.keys(query).length > 0) {
    // status_code 앞에 오도록 순서 재구성 (Schema 표 순서)
    const { status_code, duration_ms, ...head } = http;
    return { ...head, query: { ...query }, status_code, duration_ms };
  }
  return http;
}
