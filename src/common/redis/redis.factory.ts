import { Logger } from '@nestjs/common';
import Redis from 'ioredis';
import { maskUrlCredentials } from '../../config/connection-url.util';

const logger = new Logger('Redis');

/**
 * REDIS_URL 로 ioredis 클라이언트를 만들고 최초 연결을 시도합니다.
 *
 * - 연결에 실패해도 예외를 던지지 않습니다. (Redis 장애 시에도 RDB 로 기동)
 *   ioredis 가 백그라운드에서 계속 재연결하며, 연결되면 'ready' 이벤트가 발생합니다.
 * - enableOfflineQueue=false: 끊긴 동안 명령을 쌓아 두지 않고 즉시 실패시킵니다.
 *   → 요청이 Redis 재연결을 기다리며 멈추지 않고, 호출자가 RDB 로 폴백할 수 있습니다.
 */
export async function createRedisClient(
  url: string,
  name: string,
  options: { connectTimeoutMs?: number; encrypted?: boolean } = {},
): Promise<Redis> {
  const client = new Redis(url, {
    lazyConnect: true,
    enableOfflineQueue: false,
    maxRetriesPerRequest: 1,
    connectTimeout: options.connectTimeoutMs ?? 3000,
    // 끊긴 소켓 정리 대기(기본 2초)를 줄여 종료·테스트가 지연되지 않게 함
    disconnectTimeout: 500,
    connectionName: `dga_comm-${name}`,
    retryStrategy: (times) => Math.min(times * 500, 5000),
  });

  // 장애 중 재시도마다 error 가 반복되므로, 끊김/복구 시점에만 로그를 남깁니다.
  let healthy = false;
  client.on('ready', () => {
    healthy = true;
    logger.log(
      `[${name}] connected: ${maskUrlCredentials(url)}${
        options.encrypted ? ' (encrypted)' : ''
      }`,
    );
  });
  client.on('error', (err: Error) => {
    if (healthy) {
      healthy = false;
      logger.warn(`[${name}] connection lost: ${err.message}`);
    }
  });

  try {
    await client.connect();
  } catch (err) {
    logger.warn(
      `[${name}] initial connect failed, continuing without Redis (retrying in background): ${
        (err as Error)?.message ?? err
      }`,
    );
  }

  return client;
}
