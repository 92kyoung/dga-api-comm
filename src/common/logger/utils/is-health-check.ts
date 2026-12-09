/**
 * 헬스체크 요청 판별. 요청 완료 로그(LoggerModule)와 trace(trace.ts)에서 제외할 때 쓴다.
 * trace.ts 가 앱보다 먼저 로드하므로 다른 모듈에 의존하지 않는다.
 */

/** /health, /<global prefix>/health (쿼리스트링 무시) */
export function isHealthCheckPath(url: string | undefined): boolean {
  return /(^|\/)health\/?$/.test((url ?? '').split('?')[0]);
}
