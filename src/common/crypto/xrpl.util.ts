import { deriveAddress } from 'ripple-keypairs';

/**
 * [XRPL Util] XRPL 체인 지원을 위한 주소·공개키·서명 형식 변환 유틸리티
 *
 * MPC 클러스터는 이더리움 기준 형식으로 결과를 돌려주므로(공개키 0x..., 서명 r‖s‖v 65바이트),
 * XRPL 체인 계정/서명에서는 아래 함수로 XRPL 형식으로 변환합니다.
 *
 * | 구분          | secp256k1 (CGGMP)              | ed25519 (FROST)          |
 * |---------------|--------------------------------|--------------------------|
 * | MPC 공개키    | 0x02/03 + 32바이트 (압축 33B)  | 0x + 32바이트 (원본)     |
 * | SigningPubKey | 02/03 + 32바이트 (0x 제거)     | ED + 32바이트            |
 * | MPC 서명      | r‖s‖v 65바이트                 | R‖S 64바이트             |
 * | TxnSignature  | v 제거 → low-S → DER(70~72B)   | 64바이트 그대로          |
 */

export type KeyCurve = 'secp256k1' | 'ed25519';

/** secp256k1 곡선 차수 n (low-S 정규화 기준) */
const SECP256K1_N = BigInt(
  '0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141',
);

/** XRPL classic 주소 형식 (r로 시작하는 base58, 25~35자) */
export const XRPL_ADDRESS_REGEX = /^r[1-9A-HJ-NP-Za-km-z]{24,34}$/;

/** 이더리움 주소 형식 (0x + 40자리 hex) */
export const EVM_ADDRESS_REGEX = /^0x[a-fA-F0-9]{40}$/;

/** chainId가 XRPL 체인인지 판별 (예: xrpl:testnet, xrpl:mainnet) */
export function isXrplChain(chainId?: string | null): boolean {
  return !!chainId && chainId.toLowerCase().startsWith('xrpl:');
}

/**
 * 주소 정규화: 이더리움(0x) 주소만 소문자로 바꾸고, 그 외(XRPL base58 등)는 원문 그대로 둡니다.
 * XRPL 주소는 대소문자를 구분하므로 절대 소문자로 바꾸면 안 됩니다.
 */
export function normalizeAddress(address?: string | null): string {
  if (!address) return '';
  const trimmed = address.trim();
  return /^0x/i.test(trimmed) ? trimmed.toLowerCase() : trimmed;
}

function stripHex(hex: string): string {
  return (
    hex.startsWith('0x') || hex.startsWith('0X') ? hex.slice(2) : hex
  ).toUpperCase();
}

/**
 * MPC 공개키 → XRPL SigningPubKey 형식 (0x 없는 대문자 hex, 33바이트)
 * - secp256k1 압축 33바이트(02/03...): 그대로
 * - secp256k1 비압축 65바이트(04...): 압축 형식으로 변환
 * - ed25519 원본 32바이트: 앞에 'ED' 추가
 * - 이미 'ED' + 32바이트: 그대로
 */
export function toXrplPublicKey(publicKey: string): string {
  const hex = stripHex(publicKey);
  if (hex.length === 66 && /^(02|03|ED)/.test(hex)) return hex;
  if (hex.length === 64) return 'ED' + hex;
  if (hex.length === 130 && hex.startsWith('04')) {
    const x = hex.slice(2, 66);
    const y = BigInt('0x' + hex.slice(66));
    return (y % 2n === 0n ? '02' : '03') + x;
  }
  throw new Error(`Unsupported public key format for XRPL: ${publicKey}`);
}

/** XRPL SigningPubKey 형식으로부터 곡선 판별 */
export function curveOfXrplPublicKey(xrplPublicKey: string): KeyCurve {
  return xrplPublicKey.toUpperCase().startsWith('ED') ? 'ed25519' : 'secp256k1';
}

/** MPC 공개키 → XRPL classic 주소 (r...) */
export function deriveXrplAddress(publicKey: string): string {
  return deriveAddress(toXrplPublicKey(publicKey));
}

/**
 * MPC secp256k1 서명 → XRPL TxnSignature (DER, low-S, 0x 없는 대문자 hex)
 * 입력: 65바이트 r‖s‖v 또는 64바이트 r‖s hex, 혹은 { r, s } 객체/JSON 문자열
 */
export function toXrplDerSignature(
  signature: string | { r: string; s: string },
): string {
  let sig: string | { r: string; s: string } = signature;
  if (typeof sig === 'string' && sig.trim().startsWith('{')) {
    sig = JSON.parse(sig) as { r: string; s: string };
  }
  let rHex: string;
  let sHex: string;
  if (typeof sig === 'object' && sig !== null) {
    rHex = stripHex(String(sig.r));
    sHex = stripHex(String(sig.s));
  } else {
    const hex = stripHex(String(sig));
    if (hex.length !== 130 && hex.length !== 128) {
      throw new Error(
        `Invalid secp256k1 signature length: ${hex.length / 2} bytes (expected 64 or 65)`,
      );
    }
    rHex = hex.slice(0, 64);
    sHex = hex.slice(64, 128);
  }

  const r = BigInt('0x' + rHex);
  let s = BigInt('0x' + sHex);
  if (s > SECP256K1_N / 2n) {
    s = SECP256K1_N - s; // low-S 정규화 (XRPL은 low-S만 허용)
  }

  const encodeInt = (value: bigint): Buffer => {
    let bytes = Buffer.from(value.toString(16).padStart(64, '0'), 'hex');
    while (bytes.length > 1 && bytes[0] === 0x00 && (bytes[1] & 0x80) === 0) {
      bytes = bytes.subarray(1); // 불필요한 앞자리 0 제거
    }
    if (bytes[0] & 0x80) {
      bytes = Buffer.concat([Buffer.from([0x00]), bytes]); // 음수로 해석되지 않도록 0x00 추가
    }
    return Buffer.concat([Buffer.from([0x02, bytes.length]), bytes]);
  };

  const body = Buffer.concat([encodeInt(r), encodeInt(s)]);
  return Buffer.concat([Buffer.from([0x30, body.length]), body])
    .toString('hex')
    .toUpperCase();
}

/** MPC ed25519 서명 → XRPL TxnSignature (64바이트, 0x 없는 대문자 hex) */
export function toXrplEd25519Signature(signature: string): string {
  const hex = stripHex(signature);
  if (hex.length !== 128) {
    throw new Error(
      `Invalid ed25519 signature length: ${hex.length / 2} bytes (expected 64)`,
    );
  }
  return hex;
}
