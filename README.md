# dga-api-comm

DGA API 서비스(wallet, tx-manager, mpc, single-hsm 등)의 **공통 표준 모음**과 레퍼런스 구현입니다. (pnpm · Node 26 · NestJS 11)

각 표준은 `src/utils/<표준>/` 폴더 하나에 독립적으로 들어 있어, **폴더째 복사해** 각 서비스에 적용합니다. 상세 문서는 폴더와 함께 복사되도록 각 표준의 `docs/` 안에 있습니다.

## 표준 목록

| 표준                                      | 내용                                                  | 코드                                                                     | 문서                                    | 데모                                |
| ----------------------------------------- | ----------------------------------------------------- | ------------------------------------------------------------------------ | --------------------------------------- | ----------------------------------- |
| [Logger](src/utils/logger/docs/README.md) | 로그 Schema, trace_id/span_id 추적, 출력·보관, 마스킹 | [src/utils/logger](src/utils/logger/) + [src/tracing.ts](src/tracing.ts) | [docs](src/utils/logger/docs/README.md) | [src/demo/logger](src/demo/logger/) |

## 실행

```bash
pnpm install
cp .env.example .env   # 필요 시 수정
pnpm start:dev

pnpm test       # 단위 테스트 (각 표준 폴더의 *.spec.ts)
pnpm test:e2e   # e2e 테스트 (test/<표준>.e2e-spec.ts)
```

## 새 표준 추가 규칙

다른 표준(예: 에러 코드, 응답 형식, 설정 검증 등)을 추가할 때 아래 형태를 맞춥니다. 서비스에 복사해 갈 때 폴더 하나만 가져가면 되도록 하기 위함입니다.

| 항목        | 위치 / 규칙                                                                                              |
| ----------- | -------------------------------------------------------------------------------------------------------- |
| 코드        | `src/utils/<name>/` 폴더 하나에 모두 둔다                                                                |
| 공개 API    | `src/utils/<name>/index.ts`. 다른 표준이나 서비스 코드는 이 파일로만 import (내부 파일 직접 import 금지) |
| Nest 모듈   | `src/utils/<name>/<name>.module.ts` → `app.module.ts` 에 등록                                            |
| 문서        | `src/utils/<name>/docs/README.md` (개요·공개 API), `docs/integration.md` (서비스 적용 절차)              |
| 단위 테스트 | 같은 폴더의 `*.spec.ts`                                                                                  |
| e2e 테스트  | `test/<name>.e2e-spec.ts`                                                                                |
| 데모 API    | `src/demo/<name>/` → `demo.module.ts` 에 등록                                                            |
| 환경변수    | `.env.example` 에 `# COMM-<NAME>` 구역으로 추가                                                          |
| 이 README   | [표준 목록](#표준-목록) 에 행만 추가. 표준별 상세 내용은 각 표준의 `docs/` 에 작성                       |

## 로컬 관측 환경

[observability/](observability/) 에 로컬용 Grafana + Loki(로그) + Tempo(흐름) 구성이 있습니다. **데모·로컬 확인 전용이며 통합/운영 환경에는 포함하지 않습니다.** (이미지 빌드에서도 제외) 사용법은 [Logger 문서](src/utils/logger/docs/README.md#로컬에서-로그흐름-보기-grafana) 를 참고하세요.
