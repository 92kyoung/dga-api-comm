/**
 * .env 접속 URL 유틸 (DB_URL, REDIS_URL)
 *
 * DB_URL 형식: postgres://user:pass@host:port/db[?synchronize=true]
 * - synchronize 쿼리 파라미터로 TypeORM synchronize 를 켜고 끕니다.
 *   (운영: 쿼리 없음 → false / 개발: ?synchronize=true → true)
 * - synchronize 파라미터는 실제 DB 접속 URL 에서 제거합니다.
 * - 비밀번호에 특수문자(@, :, /, # 등)가 있으면 퍼센트 인코딩해야 합니다. (예: @ → %40)
 */

export interface DbConnectionConfig {
  /** synchronize 파라미터를 제거한 실제 접속 URL */
  url: string;
  synchronize: boolean;
}

const DB_PROTOCOLS = new Set(['postgres:', 'postgresql:']);
const SYNCHRONIZE_PARAM = 'synchronize';

export function parseDbUrl(raw: string): DbConnectionConfig {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new Error('DB_URL is not a valid URL');
  }

  if (!DB_PROTOCOLS.has(url.protocol)) {
    throw new Error(
      `DB_URL must start with postgres:// or postgresql:// (got ${url.protocol})`,
    );
  }

  const param = url.searchParams.get(SYNCHRONIZE_PARAM);
  let synchronize = false;
  if (param !== null) {
    const lower = param.toLowerCase();
    if (lower === 'true') {
      synchronize = true;
    } else if (lower !== 'false') {
      throw new Error(
        `DB_URL synchronize must be 'true' or 'false' (got '${param}')`,
      );
    }
    url.searchParams.delete(SYNCHRONIZE_PARAM);
  }

  return { url: url.toString(), synchronize };
}

/** 로그 출력용: URL 의 비밀번호를 **** 로 가립니다. 파싱 불가 시 전체를 가립니다. */
export function maskUrlCredentials(raw: string): string {
  try {
    const url = new URL(raw.trim());
    if (url.password) {
      url.password = '****';
    }
    return url.toString();
  } catch {
    return '****';
  }
}
