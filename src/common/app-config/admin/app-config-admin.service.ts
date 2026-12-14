import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ConfigCipher, isEncryptedValue } from '../../crypto/config-cipher';
import { APP_CONFIG_SERVICE } from '../app-config.constants';
import { AppConfigService, ConfigSource } from '../app-config.service';
import { ConfigSyncService } from '../config-sync.service';
import { ConfigReloadResult } from '../config-reload.result';
import {
  CONFIG_DEFINITIONS,
  ConfigEffect,
  ConfigValue,
  SECRET_MASK,
  getConfigDefinition,
  isSecretConfigKey,
} from '../config.definitions';
import {
  ConfigValidationError,
  RawConfigRows,
  validateConfigs,
} from '../config.validator';
import { AppConfig } from '../entities/app-config.entity';
import { UpdateAppConfigDto } from './dto/update-app-config.dto';

/** 어드민 조회 응답의 키 하나 */
export interface AdminConfigItem {
  key: string;
  /** RDB(app_configs) 에 저장된 원본 값. 행이 없으면 null (비밀값은 마스킹) */
  rdbValue: string | null;
  /** 현재 이 인스턴스에 적용 중인 값 (기본값 포함, 미설정이면 null, 비밀값은 마스킹) */
  appliedValue: ConfigValue | null;
  /** RDB 값이 아직 반영되지 않았으면 true → 재로딩 필요 */
  pendingReload: boolean;
  /** 키 목록에 없는 키 (재로딩 시 무시됨) */
  unknown: boolean;
  secret: boolean;
  /** RDB 값이 ENC(...) 로 저장되어 있으면 true */
  encrypted: boolean;
  effect: ConfigEffect | null;
  description: string | null;
  updatedAt: Date | null;
}

export interface AdminConfigList {
  /** 현재 적용 중인 설정 버전 */
  version: number;
  /** 현재 설정을 어디서 읽었는지 (redis | rdb) */
  source: ConfigSource;
  /** 지금 재로딩하면 거부될 RDB 값 (비밀값은 마스킹) */
  rdbErrors: ConfigValidationError[];
  configs: AdminConfigItem[];
}

export interface AdminConfigUpdateResult {
  key: string;
  /** 저장된 값 (비밀값은 마스킹) */
  rdbValue: string | null;
  /** ENC(...) 로 저장했으면 true (비밀값 평문은 서버가 암호화해서 저장) */
  encrypted: boolean;
  /** 항상 true: 재로딩(POST /admin/configs/reload) 전까지 반영되지 않음 */
  pendingReload: boolean;
}

/**
 * [AppConfigAdminService] 어드민 설정 조회/수정/재로딩
 *
 * - 조회: RDB 원본 값과 적용 중인 값을 나란히 보여 줍니다. 비밀값은 마스킹합니다.
 * - 수정: RDB 값만 바꿉니다. 재로딩 전까지 서비스에는 반영되지 않습니다.
 *   비밀값(정의의 secret: true, 현재 INTERNAL_API_KEY)은 RDB 에 항상 ENC(...) 로 저장합니다.
 *   - 평문을 보내면 서버가 CONFIG_ENCRYPTION_KEY 로 암호화해서 저장 (키가 없으면 400)
 *   - ENC(...) 를 보내면 이 서버의 키로 복호화되는지 확인한 뒤 그대로 저장
 *   비밀값이 아닌 키에 ENC(...) 를 보내면 400
 * - 재로딩: ConfigSyncService.reload() 로 검증 → Redis 갱신 → 다른 인스턴스 전파
 * - 조회·수정 모두 service = 'wallet' 행만 다룹니다. (app_configs 는 tx-manager 와 공유)
 */
@Injectable()
export class AppConfigAdminService {
  constructor(
    @InjectRepository(AppConfig)
    private readonly repository: Repository<AppConfig>,
    private readonly appConfig: AppConfigService,
    private readonly configSync: ConfigSyncService,
    private readonly cipher: ConfigCipher,
  ) {}

  async list(): Promise<AdminConfigList> {
    // 이 서비스(wallet) 행만 조회 (tx-manager 행은 보이지 않음)
    const entities = await this.repository.find({
      where: { service: APP_CONFIG_SERVICE },
    });
    const byKey = new Map(entities.map((e) => [e.key, e]));

    const rows: RawConfigRows = {};
    for (const entity of entities) {
      rows[entity.key] = entity.value;
    }
    // 지금 RDB 값으로 재로딩하면 적용될 값 (pendingReload 판단용)
    const next = validateConfigs(rows, this.cipher);

    const definedKeys = Object.keys(CONFIG_DEFINITIONS);
    const extraKeys = entities
      .map((e) => e.key)
      .filter((key) => !definedKeys.includes(key))
      .sort();

    const configs = [...definedKeys, ...extraKeys].map((key) => {
      const entity = byKey.get(key);
      const definition = getConfigDefinition(key);
      const secret = isSecretConfigKey(key);
      const applied = this.appConfig.get(key) ?? null;
      const hasError = next.errors.some((e) => e.key === key);
      const nextValue = next.values[key] ?? null;

      return {
        key,
        rdbValue: this.mask(secret, entity?.value ?? null),
        appliedValue: this.mask(secret, applied),
        pendingReload: definition ? hasError || nextValue !== applied : false,
        unknown: !definition,
        secret,
        encrypted: isEncryptedValue(entity?.value),
        effect: definition?.effect ?? null,
        description: entity?.description ?? null,
        updatedAt: entity?.updatedAt ?? null,
      };
    });

    return {
      version: this.appConfig.getVersion(),
      source: this.appConfig.getSource(),
      rdbErrors: next.errors.map((e) => this.maskError(e)),
      configs,
    };
  }

  /** RDB 값만 수정합니다. (없으면 새로 만듦) 재로딩 전까지 반영되지 않습니다. */
  async update(
    key: string,
    dto: UpdateAppConfigDto,
  ): Promise<AdminConfigUpdateResult> {
    const definition = getConfigDefinition(key);
    if (!definition) {
      throw new NotFoundException(`Unknown config key: ${key}`);
    }

    const value = dto.value === null ? null : dto.value.trim();
    if (key === 'INTERNAL_API_KEY' && !value) {
      // 비우고 재로딩하면 어드민 API 가 503 으로 잠기므로 API 로는 비우지 못하게 막습니다.
      throw new BadRequestException(
        'INTERNAL_API_KEY cannot be emptied via the admin API (it would lock the admin API)',
      );
    }

    // 비밀값 평문 → 서버가 암호화해서 저장. 키가 없으면 평문으로 저장하지 않고 거부합니다.
    const encryptOnSave =
      definition.secret === true && !!value && !isEncryptedValue(value);
    if (encryptOnSave && !this.cipher.enabled) {
      throw new BadRequestException(
        `${key} is a secret and is stored encrypted, but CONFIG_ENCRYPTION_KEY is not set on this server`,
      );
    }

    // 값 하나만 먼저 검증해, 재로딩 때 거부될 값은 저장 단계에서 막습니다.
    // (ENC 는 이 서버의 키로 복호화되는지까지 확인, 비밀값이 아닌 키의 ENC 는 거부)
    const result = validateConfigs({ [key]: value }, this.cipher);
    const error = result.errors.find((e) => e.key === key);
    if (error) {
      throw new BadRequestException(
        `Invalid value for ${key}: ${error.value} (${error.reason})`,
      );
    }

    const stored =
      encryptOnSave && value !== null ? this.cipher.encrypt(value) : value;

    // 이 서비스(wallet) 행만 수정·생성 (같은 키의 tx-manager 행은 건드리지 않음)
    const existing = await this.repository.findOneBy({
      service: APP_CONFIG_SERVICE,
      key,
    });
    const entity =
      existing ?? this.repository.create({ service: APP_CONFIG_SERVICE, key });
    entity.value = stored;
    if (dto.description !== undefined) {
      entity.description = dto.description;
    }
    await this.repository.save(entity);

    return {
      key,
      rdbValue: this.mask(isSecretConfigKey(key), stored),
      encrypted: isEncryptedValue(stored),
      pendingReload: true,
    };
  }

  /** 재로딩 트리거. 결과의 errors 값은 비밀값이면 마스킹합니다. */
  async reload(): Promise<ConfigReloadResult> {
    const result = await this.configSync.reload();
    return { ...result, errors: result.errors.map((e) => this.maskError(e)) };
  }

  private mask<T extends ConfigValue | null>(
    secret: boolean,
    value: T,
  ): T | string {
    if (!secret || value === null || value === '') {
      return value;
    }
    return SECRET_MASK;
  }

  private maskError(error: ConfigValidationError): ConfigValidationError {
    return isSecretConfigKey(error.key)
      ? { ...error, value: SECRET_MASK }
      : error;
  }
}
