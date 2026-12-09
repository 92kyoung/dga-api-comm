import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Put,
  UseGuards,
} from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { ConfigReloadResult } from '../config-reload.result';
import { ADMIN_API_KEY_HEADER, AdminApiKeyGuard } from './admin-api-key.guard';
import {
  AdminConfigList,
  AdminConfigUpdateResult,
  AppConfigAdminService,
} from './app-config-admin.service';
import { UpdateAppConfigDto } from './dto/update-app-config.dto';

/**
 * [AppConfigAdminController] 런타임 설정 어드민 API (/v3/wallet/admin/configs)
 *
 * 모든 요청은 x-admin-api-key 헤더가 INTERNAL_API_KEY 와 같아야 합니다.
 * INTERNAL_API_KEY 가 등록되지 않았으면 503 을 반환합니다.
 */
@ApiTags('Admin Configs')
@ApiHeader({
  name: ADMIN_API_KEY_HEADER,
  required: true,
  description: 'app_configs 의 INTERNAL_API_KEY 값',
})
@ApiResponse({ status: 401, description: 'x-admin-api-key 누락 또는 불일치' })
@ApiResponse({ status: 503, description: 'INTERNAL_API_KEY 미등록' })
@UseGuards(AdminApiKeyGuard)
@Controller('admin/configs')
export class AppConfigAdminController {
  constructor(private readonly adminService: AppConfigAdminService) {}

  @Get()
  @ApiOperation({
    summary: '설정 조회 (RDB 원본 값과 적용 중인 값, 비밀값 마스킹)',
  })
  list(): Promise<AdminConfigList> {
    return this.adminService.list();
  }

  @Post('reload')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      '설정 재로딩 (RDB 재조회 → 검증 → Redis 갱신 → 다른 인스턴스 전파). 검증 실패 시 ok=false, 기존 설정 유지',
  })
  reload(): Promise<ConfigReloadResult> {
    return this.adminService.reload();
  }

  @Put(':key')
  @ApiOperation({
    summary:
      'RDB 설정 값 수정 (재로딩 전까지 반영되지 않음). 비밀값은 평문을 보내면 서버가 ENC(...) 로 암호화해 저장',
  })
  @ApiResponse({
    status: 400,
    description:
      '값 형식 오류, 복호화 실패, 비밀값이 아닌 키의 ENC, CONFIG_ENCRYPTION_KEY 없이 비밀값 저장',
  })
  @ApiResponse({ status: 404, description: '알 수 없는 키' })
  update(
    @Param('key') key: string,
    @Body() dto: UpdateAppConfigDto,
  ): Promise<AdminConfigUpdateResult> {
    return this.adminService.update(key, dto);
  }
}
