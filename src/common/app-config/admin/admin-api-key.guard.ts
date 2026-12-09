import {
  CanActivate,
  ExecutionContext,
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { createHash, timingSafeEqual } from 'crypto';
import { Request } from 'express';
import { AppConfigService } from '../app-config.service';

export const ADMIN_API_KEY_HEADER = 'x-admin-api-key';

/**
 * [AdminApiKeyGuard] 어드민 API 인증
 *
 * - 요청 헤더 x-admin-api-key 를 현재 적용 중인 INTERNAL_API_KEY(app_configs)와 비교합니다.
 * - INTERNAL_API_KEY 가 등록되지 않았으면 어드민 API 자체를 닫아 503 을 반환합니다.
 * - 헤더가 없거나 다르면 401 을 반환합니다.
 * - 길이와 내용으로 키를 추측하지 못하도록 SHA-256 해시끼리 고정 시간 비교합니다.
 */
@Injectable()
export class AdminApiKeyGuard implements CanActivate {
  constructor(private readonly appConfig: AppConfigService) {}

  canActivate(context: ExecutionContext): boolean {
    const expected = this.appConfig.get<string>('INTERNAL_API_KEY');
    if (!expected) {
      throw new ServiceUnavailableException(
        'Admin API is disabled: INTERNAL_API_KEY is not registered in app_configs',
      );
    }

    const request = context.switchToHttp().getRequest<Request>();
    const header = request.headers[ADMIN_API_KEY_HEADER];
    const provided = Array.isArray(header) ? header[0] : header;

    if (!provided || !this.matches(provided, expected)) {
      // 로그는 ExceptionFilter 가 남긴다 (401, http.method·path 포함)
      throw new UnauthorizedException(`Invalid ${ADMIN_API_KEY_HEADER}`);
    }
    return true;
  }

  private matches(provided: string, expected: string): boolean {
    const a = createHash('sha256').update(provided).digest();
    const b = createHash('sha256').update(expected).digest();
    return timingSafeEqual(a, b);
  }
}
