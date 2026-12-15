-- app_configs 최초 생성 + dga_comm 기본 설정 등록 (PostgreSQL)
--
-- - 여러 번 실행해도 안전합니다. (이미 있는 타입·테이블·행은 건드리지 않음)
-- - value 가 NULL 이면 코드 기본값(config.definitions.ts)이 적용됩니다.
-- - 등록 후 앱을 재기동하거나 어드민 API 로 재로딩해야 반영됩니다. (POST /admin/configs/reload)
-- - 스키마는 entities/app-config.entity.ts 와 일치해야 합니다.

-- 1. service enum (다른 서비스와 같은 테이블을 쓰면 값만 추가)
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'app_configs_service_enum') THEN
    CREATE TYPE app_configs_service_enum AS ENUM ('dga_comm');
  END IF;
END $$;
ALTER TYPE app_configs_service_enum ADD VALUE IF NOT EXISTS 'dga_comm';

-- 2. 테이블
CREATE TABLE IF NOT EXISTS app_configs (
  service     app_configs_service_enum NOT NULL DEFAULT 'dga_comm',
  key         varchar(128)             NOT NULL,
  value       text,
  description varchar(255),
  created_at  timestamptz              NOT NULL DEFAULT now(),
  updated_at  timestamptz              NOT NULL DEFAULT now(),
  CONSTRAINT pk_app_configs PRIMARY KEY (service, key)
);

-- 3. 기본 설정
INSERT INTO app_configs (service, key, value, description) VALUES
  -- Server
  ('dga_comm', 'PORT',                        '4000',        '[재기동 필요] HTTP 포트'),
  ('dga_comm', 'GLOBAL_PREFIX',               'v3/dga-comm', '[재기동 필요] API 전역 접두사'),
  -- Logger
  ('dga_comm', 'LOG_LEVEL',                   'info',        'error|warn|info|debug (재로딩 시 즉시 반영)'),
  ('dga_comm', 'LOG_DIR',                     'logs',        '[재기동 필요] 파일 로그 경로'),
  -- Redis
  ('dga_comm', 'REDIS_KEY_PREFIX',            'dga_comm:',   '[재기동 필요] Redis 키 접두사'),
  -- Security: 실제 키로 교체. 이 값이 없으면 어드민 API 가 503 (평문 또는 ENC(...))
  ('dga_comm', 'INTERNAL_API_KEY',            'CHANGE_ME',   '[비밀] 어드민 API 인증 키 (x-admin-api-key)'),
  -- OpenTelemetry (재로딩 시 즉시 반영)
  ('dga_comm', 'OTEL_EXPORTER_OTLP_ENDPOINT', NULL,          'OTel Collector 주소 (OTLP gRPC). 비우면 http://localhost:4317'),
  ('dga_comm', 'OTEL_TRACES_EXPORTER',        'none',        'Span 전송 otlp|none'),
  ('dga_comm', 'OTEL_METRICS_EXPORTER',       'none',        '메트릭 전송 otlp|none'),
  ('dga_comm', 'OTEL_LOGS_EXPORTER',          'none',        '로그 전송 otlp|none'),
  -- Sub-Signer Endpoints (사용할 때만 값 입력)
  ('dga_comm', 'WEB3SIGNER_URL',              NULL,          'Web3Signer 기본 URL'),
  ('dga_comm', 'WEB3SIGNER_URL_ETH',          NULL,          'Ethereum 계열 체인 Web3Signer URL'),
  ('dga_comm', 'WEB3SIGNER_URL_POLYGON',      NULL,          'Polygon 계열 체인 Web3Signer URL')
ON CONFLICT (service, key) DO NOTHING;
