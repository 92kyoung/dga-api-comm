# 마스킹 정책

개발자가 실수로 민감정보를 로그에 남기는 것을 막기 위해, 모든 로그가 거치는 `emit()`(logger.ts) 단계에서 모든 로그에 마스킹을 적용합니다. 서비스 코드에서 별도 마스킹을 구현하지 않습니다.

- Console, Application Log, Error Log, OTLP 로그 전송 모두 같은 결과로 출력됩니다.
- 중첩 객체와 배열 내부까지 검사합니다.
- 원본 객체는 변경하지 않습니다. (복사본을 마스킹)
- 가린 값은 `********` 로 표시합니다. (app_configs 비밀값 마스킹과 같은 문자열. 정책 `masking.mask` 로 변경 가능)

## 처리 기준

| 구분        | 대상                                                              | 결과                                             |
| ----------- | ----------------------------------------------------------------- | ------------------------------------------------ |
| 기록 금지   | Private Key, Seed, Mnemonic, MPC Key Share                        | `********`                                       |
| 기록 금지   | API Key, `x-api-key`, Authorization, Access/Refresh Token, Cookie | `********`                                       |
| 기록 금지   | DB/Redis 비밀번호, Secret, 접속 URL 의 비밀번호                   | `********`                                       |
| 기록 금지   | 요청/응답 Body 원문                                               | 기록하지 않음. 필요한 업무 필드만 `data` 에 기록 |
| 부분 마스킹 | Signature, Raw/Signed Transaction, Public Key, Digest             | 앞 10자 + 전체 길이                              |
| 그대로 기록 | EOA, Chain ID, Key ID, Tx Hash, Signer Type                       | 공개 정보 / 식별자                               |

부분 마스킹 형식

```
0xe38ebe002b5d...(132자)  →  0xe38ebe00...(len=132)
0x1234                    →  [MASKED](len=6)        # 10자 이하는 전체를 가림
```

## 필드명 매칭

필드명은 **소문자로 바꾸고 `-`, `_`, 공백을 제거**한 뒤 비교합니다. 따라서 `x-api-key`, `X_API_KEY`, `xApiKey` 는 같은 필드로 취급됩니다.

| 정책        | 매칭 방식                       | 키워드                                                                                                                                | 매칭 예                                                                            |
| ----------- | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| 기록 금지   | 키워드를 **포함**               | `privatekey` `seed` `mnemonic` `keyshare` `apikey` `authorization` `accesstoken` `refreshtoken` `cookie` `password` `passwd` `secret` | `gasPayerPrivateKey`, `dbPassword`, `REDIS_PASSWORD`, `clientSecret`, `set-cookie` |
| 부분 마스킹 | 키워드로 **끝남** (복수형 포함) | `signature` `signedtx` `signedtransaction` `rawtx` `rawtransaction` `publickey` `pubkey` `digest`                                     | `txSignature`, `signatures`, `gasPayerPublicKey`, `messageDigest`                  |

- 기록 금지가 부분 마스킹보다 우선합니다.
- 기록 금지 필드는 값이 객체여도 통째로 `********` 가 됩니다.
- 부분 마스킹 필드의 값이 객체/배열이면 그 안의 모든 문자열을 부분 마스킹합니다. (예: `signature: { r, s }`)
- "포함" 매칭은 일부러 넓게 잡았습니다. `secretName` 처럼 민감하지 않은 필드도 가려질 수 있지만, 누락보다 과잉 마스킹이 안전하다고 판단했습니다.

## 문자열 마스킹

`message`, `error.message`, `error.stack`, 그리고 `data` 안의 모든 문자열 값에는 패턴 기반 마스킹이 적용됩니다. 예외 메시지나 외부 응답 문자열에 섞여 들어온 민감정보를 잡기 위한 것입니다.

| 패턴                     | 예                                 | 결과                                   |
| ------------------------ | ---------------------------------- | -------------------------------------- |
| 접속 URL 비밀번호        | `postgres://user:pass@db:5432/app` | `postgres://user:********@db:5432/app` |
| `Bearer` / `Basic` 토큰  | `Authorization: Bearer abc.def`    | `Authorization: ******** ********`     |
| 민감 필드명 `=` / `:` 값 | `privateKey=0xabc`                 | `privateKey=********`                  |
| JSON 형태                | `{"mnemonic":"a b c"}`             | `{"mnemonic":"********"}`              |
| 이스케이프된 JSON        | `{\"x-api-key\":\"k\"}`            | `{\"x-api-key\":\"********\"}`         |
| 128자 이상 hex           | 서명, 공개키, Raw Tx 원문          | `0xaaaaaaaa...(len=132)`               |

### 한계

- **이름 없이 단독으로 쓰인 64자 hex 는 가리지 않습니다.** Private Key 와 Tx Hash / 블록 해시가 같은 길이라 구분할 수 없기 때문입니다. Private Key 를 메시지나 예외 메시지에 넣지 않는 규칙은 계속 지켜야 합니다.
- 키-값 패턴은 필드명이 목록에 있을 때만 동작합니다. `{"k":"<개인키>"}` 처럼 엉뚱한 이름이면 잡히지 않습니다.
- 그래서 마스킹은 **2차 방어선**입니다. 1차 방어선은 `data` 에 필요한 필드만 명시적으로 넣는 것입니다. (→ [usage.md](./usage.md#2-data-에는-필요한-필드만-골라-넣기))

## 특수 값 처리

| 값                                  | 결과                                                                                                                                     |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `Error` (`data` 안에 넣은 경우)     | `{ name, message(문자열 마스킹), code?, cause? }` — stack 은 기록하지 않음 (예외는 `error()` 의 두 번째 인자로 넘겨 `error` 필드로 기록) |
| `bigint`                            | 문자열 (`10n ** 18n` → `"1000000000000000000"`)                                                                                          |
| `Buffer` / TypedArray               | `[Binary len=N]` (내용은 기록하지 않음)                                                                                                  |
| `Date`                              | ISO 문자열                                                                                                                               |
| `Map` / `Set`                       | 객체 / 배열                                                                                                                              |
| `toJSON()` 보유 객체 (BigNumber 등) | `toJSON()` 결과 기준으로 처리                                                                                                            |
| 순환 참조                           | `[Circular]`                                                                                                                             |
| 깊이 10 초과                        | `[MaxDepth]`                                                                                                                             |
| 함수, Symbol                        | 제거                                                                                                                                     |

## 정책 변경

마스킹·http 필드·error 필드·보관 기간은 [log-policy.ts](../log-policy.ts) 에서 관리합니다.

- **전체 기본값 변경**: `DEFAULT_LOG_POLICY` 수정 (모든 서비스에 적용)
- **관계사·회사별 정책**: 서비스의 `src/config/log-policy.config.ts` 에 적고 `main.ts` 에서 넘깁니다. 지정한 항목만 기본값을 덮어씁니다.

```ts
setupLogger({
  policy: {
    masking: {
      redactKeywords: { add: ['accountNo'] }, // 기록 금지 추가 (필드명·문자열 패턴 모두 적용)
      partialToRedact: ['signature'], // 부분 마스킹 → 기록 금지로 강화
      partialKeywords: { remove: ['digest'] }, // 부분 마스킹 제외
    },
    http: { excludeFields: ['remote_ip', 'query'], excludePaths: ['/metrics'] }, // 기본은 전부 기록
    error: { excludeFields: ['stack'] }, // stack 미기록 (기본은 전부 기록)
    retention: { applicationDays: 90 },
  },
});
```

- 기록 금지 기본 키워드는 줄일 수 없습니다. (추가만 가능)
- 잘못된 값은 기동 시점에 오류가 납니다. 덮어쓴 항목은 기동 로그(`Logger initialized`)의 `policyOverrides` 에 남습니다.
- 보안 정책이므로 app_configs / 환경변수로 빼지 않고 코드(PR 리뷰)로만 바꿉니다.
- `excludePaths` 에 넣은 경로는 정상 응답 시 요청 완료 로그 한 줄을 통째로 남기지 않습니다. (4xx/5xx 는 기록) trace 제외는 헬스체크만 적용됩니다.

## 로그 외 용도

감사 로그를 DB 에 저장하는 등 로그 외 경로에서도 같은 정책이 필요하면 `maskData` / `maskText` 를 직접 사용할 수 있습니다.

```ts
import { maskData } from '../common/logger/log-masking';

await this.auditRepo.insert({ action, payload: maskData(payload) });
```
