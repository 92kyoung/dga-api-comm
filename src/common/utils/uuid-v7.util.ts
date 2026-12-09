import { randomBytes } from 'crypto';

let lastTimestampMs = 0;
let lastRandA = 0;

/**
 * RFC 9562 표준 UUIDv7 생성기 (Node.js 내장 crypto 기반, 외부 ESM 의존성 없음)
 *
 * 구조 (128 bit):
 * - 48 bit: Unix Epoch 밀리초 타임스탬프 (시간순 정렬 보장)
 * -  4 bit: Version = 0111 (7)
 * - 12 bit: 단조 증가 시퀀스/랜덤 (rand_a, 동일 ms 내 정렬 순서 보장)
 * -  2 bit: Variant = 10 (RFC 9562)
 * - 62 bit: CSPRNG 랜덤 (rand_b)
 */
export function generateUuidV7(timestampMs?: number): string {
  const bytes = Buffer.alloc(16);
  const rand = randomBytes(10);

  let ts: number;
  let randA: number;

  if (typeof timestampMs === 'number' && Number.isFinite(timestampMs)) {
    ts = Math.max(0, Math.floor(timestampMs));
    randA = ((rand[0] & 0x0f) << 8) | rand[1];
  } else {
    const now = Date.now();
    if (now > lastTimestampMs) {
      ts = now;
      randA = ((rand[0] & 0x0f) << 8) | rand[1];
    } else {
      // 동일 밀리초 내 연속 호출 시 rand_a를 1씩 증가시켜 단조 증가(Strict Monotonicity) 보장
      ts = lastTimestampMs;
      randA = lastRandA + 1;
      if (randA > 0x0fff) {
        ts += 1;
        randA = 0;
      }
    }
    lastTimestampMs = ts;
    lastRandA = randA;
  }

  // 48-bit Big-Endian timestamp
  bytes[0] = Math.floor(ts / 0x10000000000) & 0xff;
  bytes[1] = Math.floor(ts / 0x100000000) & 0xff;
  bytes[2] = (ts >>> 24) & 0xff;
  bytes[3] = (ts >>> 16) & 0xff;
  bytes[4] = (ts >>> 8) & 0xff;
  bytes[5] = ts & 0xff;

  // Version 7 (0x70) + 12-bit rand_a
  bytes[6] = 0x70 | ((randA >>> 8) & 0x0f);
  bytes[7] = randA & 0xff;

  // Variant 10xx (0x80) + 62-bit rand_b
  bytes[8] = (rand[2] & 0x3f) | 0x80;
  bytes[9] = rand[3];
  bytes[10] = rand[4];
  bytes[11] = rand[5];
  bytes[12] = rand[6];
  bytes[13] = rand[7];
  bytes[14] = rand[8];
  bytes[15] = rand[9];

  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}
