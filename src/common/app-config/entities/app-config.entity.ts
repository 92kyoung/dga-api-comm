import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryColumn,
  UpdateDateColumn,
} from 'typeorm';
import { AppConfigServiceName } from '../app-config.constants';

/**
 * [AppConfig] 런타임 설정 저장 테이블 (app_configs)
 *
 * - .env 의 DB / Redis 접속 정보를 제외한 나머지 설정을 key-value 로 보관합니다.
 * - wallet 과 tx-manager 가 같은 테이블을 쓰며, service 컬럼으로 구분합니다. (PK: service + key)
 *   각 서비스는 자기 service 값의 행만 읽고 씁니다.
 * - value 는 항상 문자열로 저장하고, 타입 변환/검증은 config.validator.ts 가 담당합니다.
 * - 이 테이블을 직접 수정해도 어드민 재로딩 트리거 전까지는 서비스에 반영되지 않습니다.
 * - 스키마는 scripts/migrations/20261203_create_app_configs.sql 과 일치해야 합니다.
 */
@Entity('app_configs')
export class AppConfig {
  /** 설정 소유 서비스. DB 기본값 'wallet' (마이그레이션 이전 행·구버전 INSERT 호환) */
  @PrimaryColumn({
    name: 'service',
    type: 'enum',
    enum: AppConfigServiceName,
    enumName: 'app_configs_service_enum',
    default: AppConfigServiceName.WALLET,
    primaryKeyConstraintName: 'pk_app_configs',
  })
  service: AppConfigServiceName;

  @PrimaryColumn({
    name: 'key',
    type: 'varchar',
    length: 128,
    primaryKeyConstraintName: 'pk_app_configs',
  })
  key: string;

  /** NULL 또는 빈 문자열이면 미설정으로 보고 기본값 적용 */
  @Column({ name: 'value', type: 'text', nullable: true })
  value: string | null;

  @Column({ name: 'description', type: 'varchar', length: 255, nullable: true })
  description: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
