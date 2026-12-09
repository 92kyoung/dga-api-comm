import { randomBytes } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { AppLogger } from '../../common/logger/logger';

export interface SignRequest {
  keyId: string;
  chainId: number;
  signerType: 'HSM' | 'MPC';
  digest: string;
}

/**
 * 표준 로그 작성 예시.
 *  - message: 고정된 영어 문장
 *  - data   : 필요한 업무 필드만 명시적으로 선택
 */
@Injectable()
export class DemoLoggerService {
  private readonly logger = new AppLogger(DemoLoggerService.name);

  sign(req: SignRequest): { signature: string; publicKey: string } {
    this.logger.info('Sign request accepted', {
      keyId: req.keyId, // 식별자: 그대로
      chainId: req.chainId, // 공개 정보: 그대로
      signerType: req.signerType, // 공개 정보: 그대로
      digest: req.digest, // 마스킹: 앞 10자 + 길이
    });

    const signature = `0x${randomBytes(65).toString('hex')}`;
    const publicKey = `0x04${randomBytes(64).toString('hex')}`;

    this.logger.info('Signature created', {
      keyId: req.keyId,
      signature, // 마스킹
      publicKey, // 마스킹
    });
    return { signature, publicKey };
  }
}
