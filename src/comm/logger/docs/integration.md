# 서비스 적용 가이드

NestJS 11 / Express 기반 서비스에 공통 로거를 적용하는 절차입니다.

## 1. 파일 복사

```
src/comm/logger/   → 대상 서비스 src/comm/logger/   (폴더 통째로)
src/comm/dto/      → 대상 서비스 src/comm/dto/      (공통 에러 응답 형식)
src/comm/filter/   → 대상 서비스 src/comm/filter/   (예외 필터. LoggerModule 이 등록)
```

- `*.spec.ts` 는 선택입니다. 함께 복사하면 `pnpm add -D winston-transport` 가 필요합니다.
- `docs/` 는 팀 참고용으로 함께 복사하는 것을 권장합니다.
- 기존 `src/common/logger/winston.config.ts` 등 서비스 자체 Winston 설정이 있다면 이 모듈로 대체합니다. (→ [기존 설정과 충돌하는 항목](#기존-설정과-충돌하는-항목))
- 대상 서비스의 `tsconfig.json` 에 `esModuleInterop: true` 가 필요합니다. (`import DailyRotateFile from 'winston-daily-rotate-file'`)

## 2. 의존성 추가

`nest-winston`, `@nestjs/axios` 는 대상 서비스의 NestJS 버전(`@nestjs/common`)에 맞춰 설치합니다.

| NestJS | `nest-winston` | `@nestjs/axios` |
| ------ | -------------- | --------------- |
| 11.x   | `^1.10`        | `^4`            |
| 12.x   | `^2`           | `^12`           |

```bash
# NestJS 11
pnpm add nest-winston@^1.10 @nestjs/axios@^4
# NestJS 12
pnpm add nest-winston@^2 @nestjs/axios@^12

# 공통
pnpm add winston winston-daily-rotate-file axios \
  @opentelemetry/api@~1.10 @opentelemetry/sdk-node @opentelemetry/exporter-trace-otlp-http \
  @opentelemetry/instrumentation-http @opentelemetry/instrumentation-express \
  @opentelemetry/instrumentation-nestjs-core
```

- 이 모듈이 사용하는 API(`utilities.format.nestLike`, `HttpModule`, `HttpService`)는 두 버전 조합 모두 동일하므로 코드 수정은 필요 없습니다.
- `@opentelemetry/api` 는 `sdk-node` 의 peer 범위에 맞춰야 합니다. 설치 후 `pnpm peers check` 로 확인하세요.
- pnpm 12 에서 `protobufjs` 빌드 스크립트 승인 요청이 나오면 `pnpm-workspace.yaml` 의 `allowBuilds` 에 `protobufjs: false` 를 추가합니다. (OTLP/HTTP JSON 전송에는 필요 없음)

## 3. main.ts

```ts
import './comm/logger/trace'; // 반드시 첫 줄
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import {
  AppLogger,
  closeLogger,
  NestLoggerAdapter,
  setupLogger,
} from './comm/logger';

// NestFactory.create 이전. 설정 로드 + unhandledRejection / uncaughtException 로깅 등록
setupLogger();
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

`import './comm/logger/trace'` 이 다른 import 보다 뒤에 있으면 `http` / `express` 모듈이 이미 로드된 상태라 OpenTelemetry 계측이 적용되지 않습니다.

## 4. AppModule

```ts
@Module({
  imports: [LoggerModule /* ... */],
})
export class AppModule {}
```

`LoggerModule` 은 `@Global` 이며 다음을 등록합니다.

- 모든 라우트에 `TraceMiddleware`, `HttpLoggerMiddleware`
- 전역 예외 필터 `AllExceptionsFilter` (`APP_FILTER`)
- TraceId 헤더가 자동 첨부되는 `HttpModule` (export 되므로 각 모듈에서 `HttpService` 주입 가능)

### 기존 설정과 충돌하는 항목

| 기존 설정                                                        | 조치                                                                                                                    |
| ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `WinstonModule.forRoot(...)` / `WinstonModule.createLogger(...)` | 제거                                                                                                                    |
| `app.useLogger(app.get(WINSTON_MODULE_NEST_PROVIDER))`           | 제거 (`NestLoggerAdapter` 사용)                                                                                         |
| 자체 전역 예외 필터 (`APP_FILTER` / `useGlobalFilters`)          | 제거. `AllExceptionsFilter` 가 로그와 공통 에러 응답을 함께 처리 (전역 필터가 둘이면 어느 쪽이 응답할지 불명확해짐)     |
| 서비스별 `HttpModule.register(...)`                              | 유지 가능. 단, 그 인스턴스에는 TraceId 가 자동 첨부되지 않으므로 [tracing.md](./tracing.md#axios--fetch-직접-사용) 참고 |

### 에러 응답 형식

`AllExceptionsFilter` 는 모든 HTTP 예외를 ERROR 로 기록하고 `ApiErrorResponseDto` 형식으로 응답합니다.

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

| 예외                                           | `code`                                          | `message`                                                                | `details`    |
| ---------------------------------------------- | ----------------------------------------------- | ------------------------------------------------------------------------ | ------------ |
| `HttpException` (message 배열, ValidationPipe) | `VALIDATION_ERROR`                              | `Validation failed`                                                      | message 배열 |
| `HttpException` (객체 응답)                    | `error` → `errorCode` → `INTERNAL_SERVER_ERROR` | 응답의 `message`                                                         | `null`       |
| `HttpException` (문자열 응답)                  | `INTERNAL_SERVER_ERROR`                         | 그 문자열                                                                | `null`       |
| body-parser 등 `http-errors` (413 등)          | `BAD_REQUEST`                                   | 에러 message                                                             | `null`       |
| 그 외 (5xx)                                    | `INTERNAL_SERVER_ERROR`                         | Error 의 message (없으면 `An unexpected internal server error occurred`) | `null`       |

- Nest 기본 예외(`BadRequestException` 등)는 `error` 필드가 있으므로 `code` 가 `Bad Request`, `Not Found` 처럼 기록됩니다. 업무 코드를 쓰려면 `new HttpException({ errorCode: 'KEY_NOT_FOUND', message: '...' }, 404)` 처럼 던집니다.
- 5xx 도 Error 의 message 를 그대로 응답합니다. stack 은 응답에 포함되지 않고 로그에만 기록되며, 응답 헤더 `x-trace-id` 로 해당 로그를 찾습니다. (DB·외부 시스템 에러 메시지가 그대로 노출될 수 있으므로 민감한 내용은 HttpException 으로 감싸서 던집니다)
- 성공 응답은 `ApiResponseDto.success(data)` 를 사용합니다. (`comm/logger` 에서 export)

> 이 모듈은 응답 헤더 **`x-trace-id`** 를 추가합니다. 브라우저에서 다른 도메인의 API 를 호출하는 프론트엔드가 이 헤더를 읽으려면 CORS 에서 노출해야 합니다.
>
> ```ts
> app.enableCors({ /* 기존 설정 */ exposedHeaders: ['x-trace-id'] });
> ```

## 5. 환경변수

| 변수                          | 기본값                      | 설명                                                                                                              |
| ----------------------------- | --------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `SERVICE_NAME`                | package.json 의 `name`      | 서비스 이름. Console prefix, OTel serviceName. 운영에서는 명시 권장 (예: `wallet-service`) |
| `NODE_ENV`                    | `local`                     | `production` 이면 운영 환경 (`LOG_LEVEL` 미설정 시 기본 레벨 `info`)                                              |
| `LOG_LEVEL`                   | 운영 `info` / 그 외 `debug` | `error` \| `warn` \| `info` \| `debug`                                                                            |
| `LOG_DIR`                     | `./logs`                    | 파일 로그 경로. 컨테이너에서는 `/app/logs`                                                                        |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | `http://localhost:4318`     | Span 을 보낼 OTel Collector (OTLP/HTTP). 수신처가 없어도 trace_id 생성·전파·로그 기록은 정상 동작                 |

## 6. 기존 로그 코드 전환

1. `new Logger(X.name)` → `new AppLogger(X.name)`
2. 메시지 안의 변수를 `data` 로 분리 (→ [usage.md](./usage.md))
3. 직접 구현한 문자열 자르기 마스킹 (`publicKey.slice(0, 16)` 등) 제거. 원본 값을 `data` 에 넣으면 공통 정책으로 마스킹됩니다.
4. 요청/응답 Body 전체를 기록하는 코드 제거 (예: `signer.controller.ts` 의 Body 로그). 필요한 업무 필드만 `data` 로 기록
5. 프록시/LB 뒤에서 동작한다면 `http.remote_ip` 가 실제 클라이언트 IP 가 되도록 `main.ts` 에 trust proxy 설정

   ```ts
   const app = await NestFactory.create<NestExpressApplication>(AppModule, {
     logger: new NestLoggerAdapter(),
   });
   app.set('trust proxy', 1); // 앞단 프록시 홉 수 또는 신뢰할 프록시 IP 대역
   ```

기존 `Logger` 를 그대로 두어도 Schema 에 맞게 출력되지만, `data` 를 넘길 방법이 없으므로 새 코드는 `AppLogger` 를 사용합니다.

## 7. 확인

```bash
curl -i http://localhost:3000/health
# 응답 헤더 x-trace-id: 4bf92f3577b34da6a3ce929d0e0e4736   ← 이 값으로 로그 검색
grep 4bf92f3577b34da6a3ce929d0e0e4736 logs/application-*.log
# {"timestamp":"...","level":"info","context":"HttpLogger","message":"HTTP request completed","trace_id":"4bf92f3577b34da6a3ce929d0e0e4736","span_id":"...","http":{"remote_ip":"...","method":"GET","path":"/health","status_code":200,"duration_ms":1}}
```

원하는 traceId 를 직접 지정해 테스트하려면 `traceparent` 헤더를 보냅니다. (`x-trace-id` 요청 헤더는 무시됩니다)

```bash
curl -i -H "traceparent: 00-0123456789abcdef0123456789abcdef-0123456789abcdef-01" http://localhost:3000/health
```

## Docker

```dockerfile
ENV NODE_ENV=production LOG_DIR=/app/logs
RUN mkdir -p /app/logs && chown -R node:node /app/logs
USER node
VOLUME ["/app/logs"]
```

로그 디렉터리는 애플리케이션 실행 사용자에게 쓰기 권한이 있어야 합니다.

## 로그 수집기 연동 (참고)

이 모듈은 특정 수집기·저장소에 의존하지 않고 `LOG_DIR` 에 JSON Lines 파일만 남깁니다. 통합/운영 환경의 수집 방식은 인프라 정책을 따릅니다.

아래는 Loki 계열(Promtail / Grafana Alloy)로 `/app/logs/*.log` 를 수집하는 경우의 권장 사항입니다.

- `*.gz` 파일과 로테이션 상태 파일(`.*-audit.json`)은 수집 대상에서 제외합니다.
- 로그 Schema 에는 서비스 이름 필드가 없으므로, 수집기에서 `service` label 을 붙입니다. (컨테이너 이름, Job 이름 또는 static label)
- JSON stage 로 파싱한 뒤 `service`(수집기 부여), `level`, `context` 만 label 로 사용합니다.
- `trace_id`, `span_id`, `http.*` 는 값의 종류가 많아 label 로 쓰면 Loki 성능이 떨어집니다. structured metadata 로 두고 `| json | trace_id="..."` 로 조회합니다.
- Application / Error 파일을 모두 수집하면 ERROR 가 두 번 들어옵니다. 하나만 수집하거나, `filename` label 로 구분해 조회합니다.
