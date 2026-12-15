# 서비스 적용 가이드

NestJS 11 / Express 기반 서비스에 공통 로거를 적용하는 절차입니다.

## 1. 파일 복사

대상 서비스의 같은 경로로 복사합니다.

```
src/common/logger/    (폴더 통째로)
src/common/filters/   (예외 필터. LoggerModule 이 등록)
src/common/dto/       (공통 응답 형식)
src/common/utils/     (서비스 이름 조회)
```

- app-config 모듈이 있으면 로그·trace 설정(`LOG_LEVEL`, `LOG_DIR`, `OTEL_*`)을 app_configs 에서 읽고, 없으면 기본값(`info`, `logs`)으로 동작합니다. (`LoggerModule` 이 `AppConfigService` 를 선택적으로 주입받으므로 `app-config` 폴더는 함께 있어야 컴파일됩니다)
- 서비스별 로그 정책은 `src/config/log-policy.config.ts` 처럼 **공통 폴더 밖**에 둡니다. (공통 모듈을 다시 복사해도 유지되도록)
- `*.spec.ts` 는 선택입니다.
- `docs/` 는 팀 참고용으로 함께 복사하는 것을 권장합니다.
- 서비스 자체 Winston 설정(`winston.config.ts` 등)이 있다면 이 모듈로 대체합니다. (→ [기존 설정과 충돌하는 항목](#기존-설정과-충돌하는-항목))
- 대상 서비스의 `tsconfig.json` 에 `esModuleInterop: true` 가 필요합니다. (`import DailyRotateFile from 'winston-daily-rotate-file'`)

## 2. 의존성 추가

```bash
pnpm add nest-winston @nestjs/axios winston winston-daily-rotate-file axios \
  @opentelemetry/api @opentelemetry/sdk-node \
  @opentelemetry/sdk-trace @opentelemetry/sdk-metrics @opentelemetry/sdk-logs \
  @opentelemetry/exporter-trace-otlp-grpc @opentelemetry/exporter-metrics-otlp-grpc @opentelemetry/exporter-logs-otlp-grpc \
  @opentelemetry/instrumentation-http @opentelemetry/instrumentation-express
```

- `nest-winston`, `@nestjs/axios` 는 대상 서비스의 NestJS 메이저 버전과 호환되는 버전으로, `@opentelemetry/api` 는 `sdk-node` 의 peer 범위에 맞춰 설치합니다. 설치 후 `pnpm peers check` 로 확인하세요.
- `@opentelemetry/sdk-trace-base` 는 deprecated 입니다. 기존에 설치돼 있으면 제거하고 `@opentelemetry/sdk-trace` 를 사용합니다.
- pnpm 12 에서 `protobufjs` 빌드 스크립트 승인 요청이 나오면 `pnpm-workspace.yaml` 의 `allowBuilds` 에 `protobufjs: false` 를 추가합니다. (버전 확인용 스크립트라 실행하지 않아도 됩니다)

## 3. main.ts

```ts
import './common/logger/otel-trace'; // 반드시 첫 줄
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import {
  AppLogger,
  closeLogger,
  NestLoggerAdapter,
  setupLogger,
} from './common/logger/logger';
import { LOG_POLICY } from './config/log-policy.config';

// NestFactory.create 이전. 기본 설정으로 시작 + unhandledRejection / uncaughtException 로깅 등록
// (app_configs 로드 후 LoggerModule 이 LOG_LEVEL / LOG_DIR 을 적용)
setupLogger({ policy: LOG_POLICY }); // src/config/log-policy.config.ts (정책이 없으면 setupLogger())
const logger = new AppLogger('Bootstrap');

async function bootstrap() {
  const app = await NestFactory.create(AppModule, {
    logger: new NestLoggerAdapter(),
  });
  app.enableShutdownHooks();
  const port = Number(process.env.PORT ?? 3000);
  await app.listen(port);
  logger.info('Application started', { port });
}
bootstrap().catch((err) => {
  logger.error('Application failed to start', err);
  void closeLogger().finally(() => process.exit(1));
});
```

`import './common/logger/otel-trace'` 이 다른 import 보다 뒤에 있으면 `http` / `express` 모듈이 이미 로드된 상태라 OpenTelemetry 계측이 적용되지 않습니다.

## 4. AppModule

```ts
@Module({
  imports: [AppConfigModule /* 및 의존 모듈 */, LoggerModule /* ... */],
})
export class AppModule {}
```

`LoggerModule` 은 `@Global` 이며 다음을 등록합니다.

- 모든 라우트에 `HttpLogMiddleware` (응답 헤더 `x-trace-id` + 요청 완료 로그)
- 전역 예외 필터 `HttpExceptionFilter` (`APP_FILTER`)
- app_configs 의 `LOG_DIR`, `LOG_LEVEL`, `OTEL_*` 적용 (`LOG_DIR` 외에는 재로딩 시 즉시 반영)
- `HttpModule` export (각 모듈에서 `HttpService` 주입 가능)

### 기존 설정과 충돌하는 항목

| 기존 설정                                                                                   | 조치                                                                                                                                     |
| ------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `WinstonModule.forRoot(...)` / `WinstonModule.createLogger(...)`                            | 제거                                                                                                                                     |
| `app.useLogger(app.get(WINSTON_MODULE_NEST_PROVIDER))`                                      | 제거 (`NestLoggerAdapter` 사용)                                                                                                          |
| 자체 전역 예외 필터 (`APP_FILTER` / `useGlobalFilters`)                                     | 제거. `HttpExceptionFilter` 가 로그와 공통 에러 응답을 함께 처리 (전역 필터가 둘이면 어느 쪽이 응답할지 불명확해짐)                      |
| 서비스별 `HttpModule.register(...)`                                                         | 유지 가능. OTel 이 `http` 모듈 단에서 `traceparent` 를 붙이므로 별도 조치 불필요 ([tracing.md](./tracing.md#송신))                       |
| 로그·OTel 관련 환경변수 (`LOG_LEVEL`, `LOG_DIR`, `OTEL_*`)                                  | app_configs 로 이전 (→ [5. 설정](#5-설정) 의 환경변수 표)                                                                                |
| OTel 에이전트 (`NODE_OPTIONS=--require @opentelemetry/auto-instrumentations-node/register`) | 제거. `otel-trace.ts` 와 함께 쓰면 OTel SDK 가 두 번 시작되어 app_configs 설정이 적용되지 않음 (Dockerfile 의 에이전트 설치 단계도 제거) |

### 에러 응답 형식

`HttpExceptionFilter` 는 처리되지 않은 모든 예외를 ERROR 로 기록하고 `ApiErrorResponseDto` 형식으로 응답합니다.

```json
{
  "success": false,
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Validation failed",
    "details": ["..."]
  },
  "timestamp": "2026-12-08T01:23:45.678Z"
}
```

| 예외                                           | `code`                                                        | `message`                                                                | `details`    |
| ---------------------------------------------- | ------------------------------------------------------------- | ------------------------------------------------------------------------ | ------------ |
| `HttpException` (message 배열, ValidationPipe) | `VALIDATION_ERROR`                                            | `Validation failed`                                                      | message 배열 |
| `HttpException` (객체 응답)                    | `error` → `errorCode` → 상태 코드 표준 문구(`Bad Gateway` 등) | 응답의 `message`                                                         | `null`       |
| `HttpException` (문자열 응답)                  | `INTERNAL_SERVER_ERROR`                                       | 그 문자열                                                                | `null`       |
| 그 외 (500)                                    | `INTERNAL_SERVER_ERROR`                                       | Error 의 message (없으면 `An unexpected internal server error occurred`) | `null`       |

- Nest 기본 예외(`BadRequestException` 등)는 `error` 필드가 있으므로 `code` 가 `Bad Request`, `Not Found` 처럼 기록됩니다. 업무 코드를 쓰려면 `new BadRequestException({ errorCode: 'KEY_NOT_FOUND', message: '...' })` 처럼 던집니다.
- 잘못된 JSON Body 는 Nest 가 `BadRequestException` 으로 바꾸므로 400 공통 형식으로 응답합니다.
- 로그의 `error.code` / `error.message` 는 HttpException 이면 응답과 같은 값으로 기록됩니다.
- 5xx 도 Error 의 message 를 그대로 응답합니다. stack 은 응답에 포함되지 않고 로그에만 기록되며, 응답 헤더 `x-trace-id` 로 해당 로그를 찾습니다. (DB·외부 시스템 에러 메시지가 그대로 노출될 수 있으므로 민감한 내용은 HttpException 으로 감싸서 던집니다)
- 성공 응답은 `ApiResponseDto.success(data)` 를 쓰거나, `TransformInterceptor`(`common/interceptors`)를 전역 등록해 자동으로 감쌉니다. (`LoggerModule` 은 등록하지 않음)

> 이 모듈은 응답 헤더 **`x-trace-id`** 를 추가합니다. 브라우저에서 다른 도메인의 API 를 호출하는 프론트엔드가 이 헤더를 읽으려면 CORS 에서 노출해야 합니다.
>
> ```ts
> app.enableCors({ /* 기존 설정 */ exposedHeaders: ['x-trace-id'] });
> ```

## 5. 설정

**app_configs**

| 키                            | 기본값 | 설명                                                                                                                                                                                                                         | 반영           |
| ----------------------------- | ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- |
| `LOG_LEVEL`                   | `info` | winston 레벨 입력 가능. `http` → `info`, `verbose`·`silly` → `debug` 로 변환                                                                                                                                                 | 재로딩 시 즉시 |
| `LOG_DIR`                     | `logs` | 파일 로그 경로 (작업 디렉터리 기준). 컨테이너에서는 `/app/logs`                                                                                                                                                              | 재기동         |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | (없음) | OTel Collector 주소 (OTLP **gRPC**, 예: `http://otel-collector:4317`). traces·metrics·logs 를 이 주소 하나로 보냄. 비어 있으면 OTel 기본값 (컨테이너 환경변수 `OTEL_EXPORTER_OTLP_ENDPOINT`, 없으면 `http://localhost:4317`) | 재로딩 시 즉시 |
| `OTEL_TRACES_EXPORTER`        | `none` | Span 전송 여부 (`otlp` \| `none`)                                                                                                                                                                                            | 재로딩 시 즉시 |
| `OTEL_METRICS_EXPORTER`       | `none` | 메트릭 전송 여부 (`otlp` \| `none`). http 계측의 요청 수·처리 시간                                                                                                                                                           | 재로딩 시 즉시 |
| `OTEL_LOGS_EXPORTER`          | `none` | 로그 전송 여부 (`otlp` \| `none`). 파일 로그와 같은 내용(마스킹 적용)을 OTLP 로 전송                                                                                                                                         | 재로딩 시 즉시 |

- 전송을 꺼도 trace_id 생성·전파와 파일 로그는 그대로 동작합니다. 기동·재로딩 로그 `OpenTelemetry config changed` 로 현재 주소와 신호별 전송 여부를 확인합니다.
- 프로토콜은 OTLP gRPC 로 고정입니다. Collector 에 gRPC 수신(기본 4317)이 열려 있어야 합니다.

**환경변수 (OTel SDK 가 기동 시 직접 읽는 것)**

OTel SDK 는 app_configs 보다 먼저 시작하므로, 아래 값은 `.env` 가 아니라 **컨테이너 환경변수**(Docker `-e`, k8s `env`)로 넣어야 하고, 바꾸면 재기동해야 합니다.

| 환경변수                                                                                                                                                         | 적용 여부                                                                                                              |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `OTEL_EXPORTER_OTLP_ENDPOINT`                                                                                                                                    | app_configs 의 같은 키가 **비어 있을 때만** 적용 (OTel 기본 동작)                                                      |
| `OTEL_RESOURCE_ATTRIBUTES`                                                                                                                                       | 적용. OTel 로 보내는 모든 데이터에 공통 속성을 붙임 (예: `deployment.environment=production`). 파일 로그에는 붙지 않음 |
| `OTEL_LOG_LEVEL`                                                                                                                                                 | 적용. OTel SDK 내부 로그(전송 실패 등)를 **콘솔에 직접** 출력. 없으면 출력하지 않음 (기본). 문제 조사 시에만 잠깐 사용 |
| `OTEL_TRACES_EXPORTER`, `OTEL_METRICS_EXPORTER`, `OTEL_LOGS_EXPORTER`, `OTEL_EXPORTER_OTLP_PROTOCOL`, `OTEL_SERVICE_NAME`, `OTEL_NODE_DISABLED_INSTRUMENTATIONS` | 무시. app_configs 값과 코드(gRPC, http·express 계측, `package.json` 의 `name`)가 우선                                  |

서비스 이름(`service` 필드, OTel serviceName)은 `package.json` 의 `name` 을 사용합니다. 서비스별로 올바른 이름인지 확인하세요.

## 6. 기존 로그 코드 전환

1. `new Logger(X.name)` → `new AppLogger(X.name)`
2. 메시지 안의 변수를 `data` 로 분리 (→ [usage.md](./usage.md))
3. 직접 구현한 문자열 자르기 마스킹 (`publicKey.slice(0, 16)` 등) 제거. 원본 값을 `data` 에 넣으면 공통 정책으로 마스킹됩니다.
4. 요청/응답 Body 전체를 기록하는 코드 제거 (예: `signer.controller.ts` 의 Body 로그). 필요한 업무 필드만 `data` 로 기록
5. (`http.remote_ip` 를 활성화한 경우) 프록시/LB 뒤에서 동작한다면 실제 클라이언트 IP 가 되도록 `main.ts` 에 trust proxy 설정

   ```ts
   const app = await NestFactory.create<NestExpressApplication>(AppModule, {
     logger: new NestLoggerAdapter(),
   });
   app.set('trust proxy', 1); // 앞단 프록시 홉 수 또는 신뢰할 프록시 IP 대역
   ```

기존 `Logger` 를 그대로 두어도 Schema 에 맞게 출력되지만, `data` 를 넘길 방법이 없으므로 새 코드는 `AppLogger` 를 사용합니다.

## 7. 확인

```bash
curl -i http://localhost:3000/<임의 API>
# 응답 헤더 x-trace-id: 4bf92f3577b34da6a3ce929d0e0e4736   ← 이 값으로 로그 검색
grep 4bf92f3577b34da6a3ce929d0e0e4736 logs/application-*.log
# {"timestamp":"...","level":"info","service":"wallet","context":"HttpLogger","message":"HTTP request completed","trace_id":"4bf92f3577b34da6a3ce929d0e0e4736","span_id":"...","http":{"method":"GET","path":"/...","status_code":200,"duration_ms":1}}
```

- `/health` 는 trace 에서 제외되어 trace_id 가 없으므로 확인용으로 쓰지 않습니다.
- 원하는 traceId 를 직접 지정해 테스트하려면 `traceparent` 헤더를 보냅니다. (`x-trace-id` 요청 헤더는 무시됩니다)

```bash
curl -i -H "traceparent: 00-0123456789abcdef0123456789abcdef-0123456789abcdef-01" http://localhost:3000/<임의 API>
```

## Docker

```dockerfile
# LOG_DIR 은 app_configs 기본값 logs (WORKDIR /app 기준 /app/logs)
RUN mkdir -p /app/logs && chown -R node:node /app/logs
USER node
VOLUME ["/app/logs"]
```

로그 디렉터리는 애플리케이션 실행 사용자에게 쓰기 권한이 있어야 합니다.

## 로그 수집기 연동 (참고)

이 모듈은 특정 수집기·저장소에 의존하지 않고 `LOG_DIR` 에 JSON Lines 파일만 남깁니다. 통합/운영 환경의 수집 방식은 인프라 정책을 따릅니다.

아래는 Loki 계열(Promtail / Grafana Alloy)로 `/app/logs/*.log` 를 수집하는 경우의 권장 사항입니다.

- `*.gz` 파일과 로테이션 상태 파일(`.*-audit.json`)은 수집 대상에서 제외합니다.
- JSON stage 로 파싱한 뒤 `service`, `level`, `context` 만 label 로 사용합니다.
- `trace_id`, `span_id`, `http.*` 는 값의 종류가 많아 label 로 쓰면 Loki 성능이 떨어집니다. structured metadata 로 두고 `| json | trace_id="..."` 로 조회합니다.
- Application / Error 파일을 모두 수집하면 ERROR 가 두 번 들어옵니다. 하나만 수집하거나, `filename` label 로 구분해 조회합니다.
