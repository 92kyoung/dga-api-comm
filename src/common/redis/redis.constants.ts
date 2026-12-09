/** 일반 명령(GET/SET/PUBLISH 등)용 공용 Redis 클라이언트 주입 토큰 */
export const REDIS_CLIENT = Symbol('REDIS_CLIENT');

/** Pub/Sub 구독 전용 Redis 클라이언트 주입 토큰 (구독 모드에서는 일반 명령 불가) */
export const REDIS_SUBSCRIBER = Symbol('REDIS_SUBSCRIBER');
