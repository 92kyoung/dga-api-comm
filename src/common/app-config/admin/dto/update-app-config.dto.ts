import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength, ValidateIf } from 'class-validator';

/** PUT /admin/configs/:key 요청 본문 */
export class UpdateAppConfigDto {
  @ApiProperty({
    description:
      '저장할 값 (문자열). null 또는 빈 문자열이면 미설정 → 재로딩 시 기본값 적용',
    example: 'debug',
    nullable: true,
    type: String,
  })
  @ValidateIf((_, value) => value !== null)
  @IsString()
  value: string | null;

  @ApiPropertyOptional({
    description: '설명 (생략하면 기존 설명 유지)',
    example: '로그 레벨',
  })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  description?: string;
}
