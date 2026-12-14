# dga-api-comm

DGA API 서비스(wallet, tx-manager, mpc, single-hsm 등)의 **공통 표준 모음**과 레퍼런스 구현입니다. (pnpm · Node 26 · NestJS 11)

각 표준은 `src/common/<표준>/` 폴더 하나에 독립적으로 들어 있어, **폴더째 복사해** 각 서비스에 적용합니다. 상세 문서는 폴더와 함께 복사되도록 각 표준의 `docs/` 안에 있습니다.

## 표준 목록

| 표준                                     | 내용                                                  | 코드                                | 문서                                   | 데모                                |
| ---------------------------------------- | ----------------------------------------------------- | ----------------------------------- | -------------------------------------- | ----------------------------------- |
| [Logger](src/common/logger/docs/README.md) | 로그 Schema, trace_id/span_id 추적, 출력·보관, 마스킹, OpenTelemetry 전송 | [src/common/logger](src/common/logger/) | [docs](src/common/logger/docs/README.md) | [src/demo/logger](src/demo/logger/) |

## 실행

```bash
pnpm install
pnpm start:dev        # PORT 환경변수 (기본 3000)

pnpm test       # 단위 테스트 (각 표준 폴더의 *.spec.ts)
```

## 새 표준 추가 규칙

다른 표준(예: 에러 코드, 응답 형식, 설정 검증 등)을 추가할 때 아래 형태를 맞춥니다. 서비스에 복사해 갈 때 폴더 하나만 가져가면 되도록 하기 위함입니다.

| 항목        | 위치 / 규칙                                                                                             |
| ----------- | ------------------------------------------------------------------------------------------------------- |
| 코드        | `src/common/<name>/` 폴더 하나에 모두 둔다                                                              |
| 공개 API    | `index.ts` 는 두지 않고 각 파일에서 직접 import. 공개 대상은 `docs/README.md` 의 공개 API 표에 적는다   |
| Nest 모듈   | `src/common/<name>/<name>.module.ts` → `app.module.ts` 에 등록                                          |
| 문서        | `src/common/<name>/docs/README.md` (개요·공개 API), `docs/integration.md` (서비스 적용 절차)            |
| 단위 테스트 | 같은 폴더의 `*.spec.ts`                                                                                 |
| 데모 API    | `src/demo/<name>/` → `demo.module.ts` 에 등록                                                           |
| 설정        | 환경변수 대신 app_configs 키로 `src/common/app-config/config.definitions.ts` 에 추가                    |
| 이 README   | [표준 목록](#표준-목록) 에 행만 추가. 표준별 상세 내용은 각 표준의 `docs/` 에 작성                      |

## 로컬 관측 환경

[deploy/observability/](deploy/observability/) 에 로컬용 Grafana + Loki(로그) + Tempo(흐름) 구성이 있습니다. **데모·로컬 확인 전용이며 통합/운영 환경에는 포함하지 않습니다.** (이미지 빌드에서도 제외) 사용법은 [Logger 문서](src/common/logger/docs/README.md#로컬에서-로그흐름-보기-grafana) 를 참고하세요.
