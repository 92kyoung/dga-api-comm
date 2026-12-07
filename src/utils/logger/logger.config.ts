import { readFileSync } from 'node:fs';
import * as path from 'node:path';

export const LOG_LEVELS = ['error', 'warn', 'info', 'debug'] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

export interface LoggerConfig {
  /** 서비스 이름 (예: wallet-service). Console prefix, 로테이션 audit 파일명, OTel serviceName 에 사용 */
  service: string;
  nodeEnv: string;
  isProduction: boolean;
  /** Console / Application Log 에 적용되는 최소 레벨 */
  level: LogLevel;
  /** 파일 로그 디렉터리. 컨테이너에서는 /app/logs */
  dir: string;
  /** HTTP 로그의 `http` 필드에서 기록하지 않을 하위 필드. 비어 있으면 전부 기록 */
  httpExclude?: readonly HttpLogField[];
  /** LOG_HTTP_EXCLUDE 에 들어온 알 수 없는 필드명 (기동 시 warn 로그로 알림) */
  httpExcludeUnknown?: readonly string[];
}

/** 로그 Schema `http` 의 하위 필드 (출력 순서 그대로) */
export const HTTP_LOG_FIELDS = [
  'remote_ip',
  'method',
  'path',
  'query',
  'status_code',
  'duration_ms',
] as const;
export type HttpLogField = (typeof HTTP_LOG_FIELDS)[number];

/**
 * LOG_HTTP_EXCLUDE 파싱. 쉼표로 구분, 대소문자·공백 무시.
 *   undefined / '' / '  '      → 제외 없음 (전부 기록)
 *   'remote_ip, QUERY'         → ['remote_ip', 'query']
 *   'remote_ip,foo'            → exclude ['remote_ip'], unknown ['foo']
 */
export function parseHttpExclude(raw: string | undefined): {
  exclude: HttpLogField[];
  unknown: string[];
} {
  const exclude = new Set<HttpLogField>();
  const unknown: string[] = [];
  for (const token of (raw ?? '').split(',')) {
    const name = token.trim().toLowerCase();
    if (!name) continue;
    if ((HTTP_LOG_FIELDS as readonly string[]).includes(name)) {
      exclude.add(name as HttpLogField);
    } else {
      unknown.push(token.trim());
    }
  }
  return { exclude: [...exclude], unknown };
}

const UNKNOWN_SERVICE = 'unknown-service';

/**
 * 서비스 이름 결정. 로거(Console prefix, audit 파일명)와 OTel(service.name) 이 같은 값을 쓴다.
 *   1) SERVICE_NAME 환경변수
 *   2) npm_package_name (pnpm / npm 스크립트로 실행한 경우)
 *   3) 실행 디렉터리의 package.json name (node dist/main.js, Docker 이미지)
 *   4) 'unknown-service'
 *
 * 모듈을 복사해 간 서비스가 SERVICE_NAME 을 빠뜨려도 다른 서비스 이름으로 찍히지 않도록
 * 특정 서비스 이름을 기본값으로 두지 않는다.
 *
 * tracing.ts 에서도 사용하므로 이 파일은 http / express 관련 모듈을 import 하지 않는다.
 */
export function resolveServiceName(
  env: NodeJS.ProcessEnv = process.env,
): string {
  if (env.SERVICE_NAME) return env.SERVICE_NAME;
  if (env.npm_package_name) return env.npm_package_name;
  try {
    const pkg = JSON.parse(
      readFileSync(path.join(process.cwd(), 'package.json'), 'utf8'),
    ) as { name?: unknown };
    if (typeof pkg.name === 'string' && pkg.name) return pkg.name;
  } catch {
    // package.json 이 없거나 읽을 수 없으면 기본값
  }
  return UNKNOWN_SERVICE;
}

/**
 * 환경변수 기반 로거 설정.
 * - SERVICE_NAME : 서비스 이름 (미설정 시 package.json 의 name, → resolveServiceName)
 * - NODE_ENV     : production 이면 운영 환경
 * - LOG_LEVEL    : error | warn | info | debug (운영 기본 info, 그 외 기본 debug)
 * - LOG_DIR      : 파일 로그 경로 (기본 ./logs, Docker 이미지에서는 /app/logs)
 * - LOG_HTTP_EXCLUDE : `http` 필드에서 뺄 하위 필드 (쉼표 구분, 예: remote_ip,query)
 *                      미설정 또는 빈 값이면 전부 기록
 */
export function loadLoggerConfig(
  env: NodeJS.ProcessEnv = process.env,
): LoggerConfig {
  const nodeEnv = env.NODE_ENV ?? 'local';
  const isProduction = nodeEnv === 'production';

  const requested = env.LOG_LEVEL?.toLowerCase();
  let level: LogLevel = isProduction ? 'info' : 'debug';
  if (requested && (LOG_LEVELS as readonly string[]).includes(requested)) {
    level = requested as LogLevel;
  }
  // 운영 환경에서는 INFO 이상만 기록한다.
  if (isProduction && level === 'debug') {
    level = 'info';
  }

  const httpExclude = parseHttpExclude(env.LOG_HTTP_EXCLUDE);

  return {
    service: resolveServiceName(env),
    nodeEnv,
    isProduction,
    level,
    dir: path.resolve(env.LOG_DIR ?? 'logs'),
    httpExclude: httpExclude.exclude,
    ...(httpExclude.unknown.length
      ? { httpExcludeUnknown: httpExclude.unknown }
      : {}),
  };
}
