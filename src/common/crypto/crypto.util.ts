import * as crypto from 'crypto';

export interface EncryptedData {
  ciphertext: string; // Hex string
  iv: string;         // Hex string (12 bytes for GCM)
  authTag: string;    // Hex string (16 bytes for GCM)
}

/**
 * 🔒 [CryptoUtil] AES-256-GCM 기반 양방향 암호화 및 무결성 검증 유틸리티
 * 
 * 엔터프라이즈 보안 요구사항에 따라 마스터 니모닉 및 개인키를
 * 인증 태그(AuthTag)가 포함된 GCM 모드로 안전하게 암호화/복호화합니다.
 */
export class CryptoUtil {
  private static readonly ALGORITHM = 'aes-256-gcm';
  private static readonly IV_LENGTH = 12; // GCM 표준 96-bit IV
  private static readonly SALT = 'WalletServiceMasterSalt2026';

  /**
   * 텍스트를 마스터 키로 AES-256-GCM 암호화합니다.
   * @param plaintext 암호화할 원본 텍스트 (예: 니모닉 12/24단어)
   * @param masterKey 마스터 암호화 키 (문자열 또는 Hex)
   */
  public static encrypt(plaintext: string, masterKey: string): EncryptedData {
    const key = this.deriveKey(masterKey);
    const iv = crypto.randomBytes(this.IV_LENGTH);

    const cipher = crypto.createCipheriv(this.ALGORITHM, key, iv);
    let ciphertext = cipher.update(plaintext, 'utf8', 'hex');
    ciphertext += cipher.final('hex');

    const authTag = cipher.getAuthTag().toString('hex');

    return {
      ciphertext,
      iv: iv.toString('hex'),
      authTag,
    };
  }

  /**
   * AES-256-GCM 암호화 데이터를 원본 텍스트로 복호화합니다.
   * @param encryptedData ciphertext, iv, authTag
   * @param masterKey 마스터 암호화 키
   */
  public static decrypt(encryptedData: EncryptedData, masterKey: string): string {
    const key = this.deriveKey(masterKey);
    const iv = Buffer.from(encryptedData.iv, 'hex');
    const authTag = Buffer.from(encryptedData.authTag, 'hex');

    const decipher = crypto.createDecipheriv(this.ALGORITHM, key, iv);
    decipher.setAuthTag(authTag);

    let decrypted = decipher.update(encryptedData.ciphertext, 'hex', 'utf8');
    decrypted += decipher.final('utf8');

    return decrypted;
  }

  /**
   * 임의의 마스터 키 문자열로부터 고정 32바이트(256-bit) 암호화 키를 파생합니다.
   */
  private static deriveKey(masterKey: string): Buffer {
    if (masterKey.length === 64 && /^[0-9a-fA-F]+$/.test(masterKey)) {
      return Buffer.from(masterKey, 'hex');
    }
    return crypto.pbkdf2Sync(masterKey, this.SALT, 100000, 32, 'sha256');
  }
}
