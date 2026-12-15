# Google Ads 연동 설명서

## 1. 구현 범위

현재 백엔드에는 다음 흐름이 구현되어 있다.

```text
Workspace Owner/Admin
  -> 이용 가능한 구독 확인
  -> Google Ads OAuth 시작
  -> Google 사용자 동의
  -> 백엔드 Callback
  -> Access/Refresh Token 암호화 저장
  -> 접근 가능한 Google Ads 계정 조회
  -> 광고주 계정 선택
  -> 중복 및 플랜 한도 검사
  -> Workspace 광고계정 등록
```

Google 로그인 OAuth와 Google Ads OAuth는 서로 다른 기능이다. Google 로그인은 사용자 인증에 사용하고, Google Ads OAuth는 사용자가 권한을 가진 광고계정에 접근하는 데 사용한다.

새 광고주는 서비스의 `새 광고계정 만들기`에서 이름, 통화, 시간대, 초대 이메일을 입력한다. 운영 MCC 아래 광고주 계정을 생성하고 관리자 초대를 보낸 뒤, 고객이 초대를 수락하고 본인의 Google OAuth로 접근을 증명하여 Workspace에 연결한다. 계정 생성/연결만으로 광고가 집행되지는 않는다. 광고비는 고객이 Google에 직접 결제하며, Google 결제수단 등록과 필요한 신원 확인은 Google 화면에서 완료해야 한다.

운영 MCC 설정과 Google 승인 없이는 실제 계정을 생성할 수 없다. Explorer(탐색자)는 조회/일부 관리 기능에는 사용할 수 있지만 **계정 생성과 사용자 초대 API는 Basic 또는 Standard가 필요하다**. [공식 접근 수준 제한](https://developers.google.com/google-ads/api/docs/api-policy/access-levels)을 확인하고 [API Overview](https://console.cloud.google.com/google/ads-apis/overview)에서 해당 프로젝트의 Basic 접근을 신청한다. 승인 외에 MCC의 계정 생성 자격도 별도로 충족해야 한다.

## 2. Google 콘솔 준비

### Google Ads

1. 연결할 Google Ads 계정에 접근 가능한 Google 사용자를 준비한다.
2. 여러 광고주 계정을 관리할 때만 관리자 계정(MCC)을 사용한다.
3. 개발 중에는 테스트 광고계정을 사용할 수 있다.
4. 운영 광고계정 접근 전에는 Google Cloud Console의 Google Ads API Overview에서 해당 프로젝트의 API 접근 수준을 확인한다. Test 접근은 테스트 계정에만 사용할 수 있다.

2026년 9월 9일부터 신규 개발자 토큰 발급 및 API 접근 수준 관리는 Google Ads API Overview로 이전되었다. API 접근 수준은 OAuth 클라이언트가 속한 Google Cloud 프로젝트에 연결된다. 기존 개발자 토큰은 API 호출에 필요하지 않으며 백엔드도 전송하지 않는다.

### Google Cloud

1. [Google Cloud Console](https://console.cloud.google.com/)에서 Google Ads 연동용 프로젝트를 선택하거나 만든다.
2. API 라이브러리에서 Google Ads API를 활성화한다.
3. [Google Ads API Overview](https://console.cloud.google.com/google/ads-apis/overview)에서 프로젝트의 접근 수준을 확인한다. Test는 테스트 계정 전용이며 운영 광고계정은 Explorer 이상이 필요하다.
4. Google Auth Platform의 OAuth 동의 화면을 External로 설정한다. 테스트 상태라면 연결할 Google 계정을 테스트 사용자에 추가한다.
5. 다음 Scope를 등록한다.

```text
https://www.googleapis.com/auth/adwords
```

6. Web application 타입 OAuth Client를 생성한다.
7. Authorized redirect URI를 정확히 등록한다.

```text
로컬
http://localhost:8000/integrations/google-ads/oauth/callback

운영
https://YOUR_BACKEND_DOMAIN/integrations/google-ads/oauth/callback
```

마지막 슬래시의 유무를 포함하여 Google Cloud에 등록한 URI와 환경변수 값이 완전히 같아야 한다.

## 3. 환경변수

`.env.dev` 또는 운영 환경변수에 다음 값을 설정한다.

```dotenv
GOOGLE_ADS_CLIENT_ID=
GOOGLE_ADS_CLIENT_SECRET=
GOOGLE_ADS_REDIRECT_URI=http://localhost:8000/integrations/google-ads/oauth/callback
GOOGLE_ADS_API_VERSION=v25
GOOGLE_ADS_TOKEN_ENCRYPTION_KEY=
GOOGLE_ADS_OAUTH_STATE_TTL_SECONDS=600
GOOGLE_ADS_MANAGER_WORKSPACE_ID=
GOOGLE_ADS_MANAGER_CONNECTION_ID=
GOOGLE_ADS_MANAGER_CUSTOMER_ID=
```

토큰 암호화 키는 아래 명령으로 생성한다.

```bash
openssl rand -base64 32
```

키를 변경하면 기존에 저장한 Google OAuth 토큰을 복호화할 수 없다. 운영에서는 암호화 키를 Secret Manager 또는 배포 플랫폼의 Secret 환경변수로 관리해야 한다.

`GOOGLE_ADS_CLIENT_ID`와 `GOOGLE_ADS_CLIENT_SECRET`은 기존 Google 로그인용 `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`과 분리한다.

이 API의 접근 권한은 `GOOGLE_ADS_CLIENT_ID`가 속한 프로젝트를 따른다. 기존 `GOOGLE_ADS_DEVELOPER_TOKEN` 환경변수는 더 이상 사용하지 않으므로 제거할 수 있다.

`MANAGER_*`는 서비스 운영자 전용 설정이다. 활성 플랫폼 관리자가 소유하고 `adwords` 권한으로 인증한 기존 암호화 연결의 Workspace/Connection ID와, 하이픈 없는 10자리 MCC ID를 지정한다. 고객 요청으로 이 값을 받지 않는다. 고객 OAuth 토큰을 운영자 권한으로 승격하지 않는다.

## 4. API

모든 Workspace API는 로그인 JWT와 활성 Workspace 멤버십을 요구한다. 연결과 계정 등록은 `owner`, `admin` 역할만 가능하다.

### 새 광고계정 생성

```http
GET /workspaces/:workspaceId/integrations/google-ads/account-creation

POST /workspaces/:workspaceId/integrations/google-ads/account-creations
Content-Type: application/json

{
  "requestId": "550e8400-e29b-41d4-a716-446655440000",
  "name": "우리 가게 광고",
  "currencyCode": "KRW",
  "timeZone": "Asia/Seoul",
  "invitationEmail": "advertiser@example.com",
  "invitationConsent": true
}

POST /workspaces/:workspaceId/integrations/google-ads/account-creations/:id/retry-invitation
Content-Type: application/json

{"invitationConsent": true}
```

모두 owner/admin 전용이다. GET은 생성 가능 여부와 최근 요청을 반환한다. API 접근 수준 부족은 `GOOGLE_ADS_ACCOUNT_CREATION_API_ACCESS_REQUIRED`로 구분하며 재로그인을 요구하지 않는다.

생성 전 Workspace 행 잠금 안에서 구독/공유 광고계정 한도를 검사하고 예약을 기록한다. Google 사전 검증 및 쓰기는 잠금 밖에서 수행한다. 동일 requestId/본문은 기존 결과만 반환하고 다른 본문은 409로 거부한다. `creating`, `created`, `unknown`은 한도를 예약하며 미해결 생성은 Workspace당 하나만 허용한다. 외부 응답이 유실된 `unknown`은 자동 재시도하지 않는다.

Google 고객 ID를 영속 저장한 뒤 초대를 보낸다. 초대 실패는 기존 고객 ID를 유지하며, 확실히 실패한 초대만 같은 이메일로 재전송할 수 있다. 고객 OAuth로 해당 계정 접근을 확인한 뒤 등록할 때 예약을 `connected`로 전환하므로 사용량이 중복 계산되지 않는다. `onboarding.reservedCustomerIds`는 한도에 이미 포함된 생성 계정을 표시한다.

운영 배포에는 `1792713600000-AddGoogleAdsAccountCreations` 마이그레이션을 적용한다. 운영에서 자동 스키마 동기화에 의존하지 않는다.

### OAuth 시작

```http
POST /workspaces/:workspaceId/integrations/google-ads/oauth/start
Authorization: Bearer {accessToken}
```

응답:

```json
{
  "authorizationUrl": "https://accounts.google.com/o/oauth2/v2/auth?..."
}
```

프론트 BFF는 이 API를 호출한 다음 브라우저를 `authorizationUrl`로 이동시킨다.

### OAuth Callback

```http
GET /integrations/google-ads/oauth/callback?code={code}&state={state}
```

이 엔드포인트는 프론트가 호출하지 않는다. Google이 사용자 동의 후 직접 호출한다.

성공 시 다음 경로로 이동한다.

```text
{FRONTEND_URL}/workspaces/{workspaceId}/advertising?googleAds=connected&connectionId={id}
```

실패 시 다음 경로로 이동한다.

```text
{FRONTEND_URL}/advertising?googleAds=connection_failed
```

### 등록 단계 조회

```http
GET /workspaces/:workspaceId/integrations/google-ads/onboarding?connectionId={optionalId}
Authorization: Bearer {accessToken}
```

현재 구독, 인증 연결, Google 광고계정을 조회해서 다음 상태를 반환한다.

- `subscription_required`: 현재 이용 가능한 구독 없음
- `authorization_required`: Google 권한 동의 필요
- `reauthorization_required`: Google 재인증 필요
- `account_setup_required`: 광고계정 없음, 관리자 계정만 있음, 미활성 또는 비활성
- `account_selection_required`: 연결 또는 재연결할 광고계정 선택 필요
- `account_limit_reached`: 신규 광고계정 연결 한도 도달
- `connected`: Google에서 확인한 활성 광고계정이 Workspace에 등록됨

응답에는 `connections`, `accounts`, `availableAccounts`, `entitlement`가 포함되며 토큰은 포함되지 않는다. Google API 장애는 가입 미완료로 위장하지 않고 오류로 반환한다. `connected`는 결제 설정, 광고 심사 또는 광고 집행 완료를 의미하지 않는다.

### 연결 목록

```http
GET /workspaces/:workspaceId/integrations/google-ads/connections
Authorization: Bearer {accessToken}
```

암호화된 토큰 값은 응답에 포함되지 않는다.

### 접근 가능한 광고계정 조회

```http
GET /workspaces/:workspaceId/integrations/google-ads/connections/:connectionId/available-accounts
Authorization: Bearer {accessToken}
```

응답 예시:

```json
[
  {
    "customerId": "1234567890",
    "name": "GrowdoAds Manager",
    "currencyCode": "",
    "timeZone": "",
    "manager": true,
    "testAccount": true,
    "status": "ENABLED"
  },
  {
    "customerId": "9876543210",
    "name": "Test Advertiser",
    "currencyCode": "KRW",
    "timeZone": "Asia/Seoul",
    "manager": false,
    "testAccount": true,
    "status": "ENABLED",
    "loginCustomerId": "1234567890"
  }
]
```

`manager: true`인 계정은 계층 표시에는 사용할 수 있지만 Workspace 광고계정으로 등록할 수 없다.

### 광고계정 등록

```http
POST /workspaces/:workspaceId/integrations/google-ads/accounts
Authorization: Bearer {accessToken}
Content-Type: application/json

{
  "connectionId": "12",
  "customerId": "9876543210",
  "loginCustomerId": "1234567890"
}
```

직접 접근하는 광고계정은 `loginCustomerId`를 생략할 수 있다.

백엔드는 요청에 포함된 계정 이름, 통화, 시간대를 받지 않는다. Google Ads API에서 다시 확인한 데이터만 저장한다.

등록 과정에서 다음 검사를 수행한다.

- Connection이 요청 Workspace에 속하는지 확인
- Google API에서 실제 접근 가능한 광고계정인지 확인
- 관리자 계정 등록 차단
- 비활성 광고계정 등록 차단
- 동일 Workspace의 중복 등록 차단
- 현재 플랜의 `ad_accounts` Entitlement 한도 확인
- Workspace 행 잠금을 사용해 동시 등록 경쟁 조건 차단
- 재인증 필요 또는 권한 철회된 기존 연결에서 새 인증 연결로 재연결할 때 기존 광고계정 ID 유지
- 기존 사용량에 포함된 계정 재연결은 추가 한도를 소비하지 않음. 연결 해제되어 사용량에서 제외된 계정의 재활성화는 한도 재검사

### 등록 광고계정 목록

```http
GET /workspaces/:workspaceId/integrations/google-ads/accounts
Authorization: Bearer {accessToken}
```

## 5. 보안 처리

### OAuth state

- 32바이트 무작위 state를 생성한다.
- Redis에 `userId`, `workspaceId`를 10분간 저장한다.
- Callback에서는 Redis Lua 연산으로 state를 조회하고 즉시 삭제한다.
- 같은 state는 두 번 사용할 수 없다.
- Callback 시점에 사용자 상태와 Workspace 역할을 다시 검사한다.

### OAuth Token

- Access Token과 Refresh Token은 AES-256-GCM으로 암호화한다.
- 각 암호문마다 새로운 12바이트 IV를 생성한다.
- 인증 태그를 저장해 암호문 변조를 감지한다.
- 엔티티의 토큰 컬럼은 기본 조회에서 제외된다.
- Access Token이 60초 안에 만료되면 Refresh Token으로 갱신한다.
- Refresh 실패 또는 Google의 401 응답은 Connection을 `reauth_required`로 변경한다.

### 테넌트 격리

Connection과 광고계정 조회 조건에는 항상 `workspaceId`가 포함된다. URL의 Workspace Context만 신뢰하며 Body로 Workspace ID를 받지 않는다.

## 6. 로컬 실행

### 기존 테스트 광고계정 연결

Google Ads API 계정 자동 생성 권한과 기존 계정의 연결 권한은 별개다. Explorer에서 자동 생성 API가 막힌 경우 Google Ads UI의 테스트 MCC 아래에서 테스트 광고주 계정을 수동으로 준비하고, 서비스에서는 기존 광고계정으로 조회·등록할 수 있다. CAPTCHA·본인 확인과 약관 수락은 필요한 경우 사용자가 직접 처리한다. 실제 운영 MCC 아래에 테스트 계정을 만들거나 광고·결제 기능을 실행하지 않는다.

Google이 테스트 계정을 `CLOSED`/`CANCELED`로 표시할 수 있으므로 로컬 `.env.dev`에 `GOOGLE_ADS_ALLOW_TEST_ACCOUNTS=true`를 설정한다. 이 예외는 `NODE_ENV=development/dev/test`이고 Google API가 `testAccount:true`라고 확인한 계정에만 적용된다. 실제 운영 계정의 비활성·정지 상태는 계속 차단한다. 기본값은 false이며 production에서는 플래그가 true여도 예외를 허용하지 않는다. 등록 상태는 Workspace의 연결 여부이며 광고 집행 상태를 의미하지 않는다.

1. PostgreSQL과 Redis를 실행한다.
2. `.env.dev`에 Google Ads 환경변수를 설정한다.
3. Google Cloud에 로컬 Callback URI를 등록한다.
4. 백엔드를 실행한다.

```bash
npm run start:dev
```

5. 프론트 서버를 실행하고 홈의 새 광고 시작하기 또는 Workspace 결제 화면의 광고계정 등록하기를 연다. 백엔드 `FRONTEND_URL`은 실행 중인 프론트 주소와 같아야 한다.
6. Google 계정 인증 버튼으로 인증을 시작한다. Google 로그인 또는 본인 확인과 광고계정 권한 동의를 완료한다.
7. Callback 후 접근 가능한 활성 광고주 계정 중 하나를 선택한다.
8. 선택한 계정 연결 버튼으로 등록하고 연결된 계정 목록을 확인한다.

계정 초기 설정이 필요한 경우 등록 화면의 Google 설정 링크로 이동한다. 최초 가입, 결제수단 등록, 광고주 인증은 Google에서 직접 처리한다. 서비스 화면으로 돌아오면 상태를 다시 확인하며 수동 재확인도 가능하다. 초기 설정 중 광고를 게시하거나 결제를 확정하는 작업은 사용자가 직접 판단한다. 서비스는 광고비를 수납하지 않는다.

현재 Starter 무료 구독도 기존 Entitlement 정책에 따라 허용한다. OAuth 시작은 유효 구독을 검사하고, 실제 계정 저장 시에는 트랜잭션 안에서 한도를 다시 검사한다. 서비스 결제는 기존 pay-rehearsal 테스트 결제이며 실제 결제 연동은 아니다. Meta와 네이버는 준비 중 표시만 제공한다. 캠페인 생성·집행은 이 등록 흐름의 구현 범위에 포함되지 않는다. 읽기 전용 캠페인·성과 조회는 아래 대시보드 API로 제공한다.

프론트는 HttpOnly 로그인 쿠키를 사용하는 Next.js BFF를 통해 OAuth 시작, 연결 목록, 접근 가능한 계정 조회, 광고계정 등록 API를 호출한다. Google 토큰과 클라이언트 비밀키는 브라우저에 전달하지 않는다. Google Ads 재인증 필요 응답은 서비스 로그인 세션을 삭제하지 않는다.

### 캠페인·성과 대시보드

`GET /workspaces/:workspaceId/integrations/google-ads/report?dateFrom=2026-10-04&dateTo=2026-11-02&accountId=3`

- 활성 Workspace 멤버(owner/admin/marketer/viewer)에게 읽기만 허용한다. 계정 연결·생성 권한은 기존 owner/admin 제한을 유지한다.
- `accountId`는 우리 DB의 광고계정 ID다. 요청 Workspace에 등록된 활성 Google Ads 계정만 조회한다. 외부 고객 ID, 인증 연결 ID나 관리자 ID를 클라이언트가 주입할 수 없다.
- 날짜는 실제 존재하는 `YYYY-MM-DD`, 양끝 포함 최대 92일이다. 둘 다 생략하면 Workspace 시간대의 오늘을 포함한 30일을 조회한다. Google Ads 성과 날짜는 각 광고계정의 `customer.time_zone`을 기준으로 한다.
- 고객 메타데이터, 날짜 필터 없는 캠페인 목록, `segments.date`를 포함한 일별 성과를 각각 조회한다. 모든 페이지를 읽으며 활동 없는 캠페인과 성과가 없는 날짜도 0으로 보존한다. 계정 조회 실패는 0 성과로 대체하지 않는다.
- 광고비는 Google의 정수 `cost_micros`를 문자열로 반환하고 BigInt로 합산한다. `1,000,000 micros = 1 통화 단위`다. CTR/CPC/CPA/ROAS는 합산한 원시 지표에서 다시 계산하며 분모가 없으면 null이다. 전환수의 소수점 기여도를 유지한다.
- 통화가 다른 계정의 광고비·전환가치는 합산하지 않는다. `summaries`는 통화별이고, 일부 계정 실패 시 성공한 계정만 집계하며 전체 응답은 `partial`로 표시한다. 모두 실패하면 `error`, 등록 계정이 없으면 `no_accounts`다.
- Google 토큰·원본 오류 응답은 프론트로 보내지 않는다. 계정별 재인증, 접근 권한 부족, 비활성 계정, 조회 한도, 일시 장애를 구분한다. 응답은 `private, no-store`다.
- `/dashboard?workspaceId=1`은 원본 디자인의 최근 30일 홈 요약(필터 없음), `/dashboard/google-ads?workspaceId=1`은 Workspace·광고계정·기간을 선택하는 상세 성과 표를 제공한다. 같은 연동 데이터와 Workspace 권한을 사용한다. 조회·새로고침 때 Google에 요청하며 예약 동기화, DB 성과 스냅샷 저장, 환율 환산은 아직 하지 않는다. `fetchedAt`은 조회 완료 시각이지 Google의 실시간 집계 보장이 아니다. 홈 이용료는 조회한 현재 플랜의 월/연 정가이며, 실제 결제 청구액으로 표시하지 않는다.
- 테스트 계정은 Google API의 `testAccount`로 표시한다. 실제 성과를 생성하지 않으며 캠페인이 없을 수 있다. 값이 있는 화면 검증에는 격리된 테스트 fixture를 사용한다. 명시적인 요청이 있는 경우에만 Google이 테스트 계정이라고 확인한 계정에 일시중지 캠페인을 준비하며, 실제 운영 계정의 캠페인·예산·결제 정보는 변경하지 않는다.

공식 참고: [날짜 범위](https://developers.google.com/google-ads/api/docs/query/date-ranges), [0 성과 처리](https://developers.google.com/google-ads/api/docs/reporting/zero-metrics), [페이지 처리](https://developers.google.com/google-ads/api/docs/reporting/paging).

### 테스트 캠페인 생성

`POST /workspaces/:workspaceId/integrations/google-ads/campaigns`는 owner/admin/marketer가 사용한다. 입력은 `requestId`(UUIDv4), 등록된 `accountId`, `name`(1~128자), `dailyBudgetMicros`(정수 문자열, 1~1,000,000,000,000)다. 예를 들어 KRW 1,000원의 일일 예산은 `1000000000` micros다. 플랜의 유효 구독을 확인하며 계정 수는 늘리지 않는다.

- 로컬 개발·테스트 환경의 `GOOGLE_ADS_ALLOW_TEST_ACCOUNTS=true`에서만 동작한다. 쓰기 전 Google 고객 정보를 새로 조회해 `testAccount=true`, `manager=false`, 등록된 고객 ID와 통화를 확인한다. 운영 계정은 예산이 작아도 허용하지 않는다.
- 예산과 SEARCH 캠페인을 단일 `googleAds:mutate`의 `partialFailure=false`로 생성한다. 상태는 서버가 `PAUSED`로 고정하며 비정치 테스트 캠페인이다. `searchAd` 입력 시 광고그룹 1개, 반응형 검색 광고 1개, 키워드도 같은 요청에서 생성하며 각각 `PAUSED`로 고정한다. 결제수단·실제 게재나 기존 캠페인·예산의 변경 API는 제공하지 않는다.
- PostgreSQL Workspace/광고계정 행 락으로 요청을 예약하고 커밋한 다음 Google에 쓴다. 같은 요청 ID·같은 내용은 저장된 결과를 반환하고 다른 내용은 409다. 응답 유실·서버 중단·저장 실패는 재전송하지 않으며 해당 계정의 추가 생성을 차단한다. 예산·캠페인에 대한 외부 쓰기의 정확히 한 번 보장을 주장하지 않는다.
- `GET /workspaces/:workspaceId/integrations/google-ads/campaigns/requests/:requestId`로 요청 상태를 조회한다. `created`만 성공이다. `creating/unknown`이면 새 요청으로 우회하지 않고 Google/성과 조회 결과와 요청 기록을 운영자가 대조해야 한다. 별도 자동 재시도·복구 작업은 없다.
- 화면은 `/workspaces/:workspaceId/campaigns/new`다. 예산은 해당 계정 통화의 일일 예산이며 서비스 이용료나 실제 사용 광고비가 아니다. 생성 후 기존 홈·성과 조회에서 Google의 캠페인과 예산을 확인한다.

`searchAd`는 `adGroupName`, `cpcBidMicros`, `finalUrl`, `headlines`, `descriptions`, `keywords`, `keywordMatchType`을 받는다. 공개 HTTPS URL과 공백 제거 후 고유한 제목 3~15개(표시 폭 30), 설명 2~4개(폭 90), 키워드 1~20개(각 80자·10단어 이하)를 검증한다. 한글 등 전각 문자의 폭을 고려한다. 키워드 매칭은 EXACT/PHRASE만 허용하며 동적 문구·핀 고정·광고 이미지는 이 단계에 포함되지 않는다. `cpcBidMicros`는 일일 예산과 별개인 광고그룹 클릭 입찰가다. Google 정책상 최종 승인까지 보장하지 않는다.

기존 캠페인만 생성한 요청은 `searchAd=null`, 광고그룹·광고 식별자가 null인 상태로 보존한다. 기존 요청 해시와 재전송 동작도 유지한다. 새 요청은 모든 문구·키워드·URL·입찰가를 해시에 포함하고 요청 기록에 저장한다. `GET .../campaigns/requests/:requestId/details`는 완료된 요청에 한해 해당 Workspace의 등록 계정에서 Google 광고그룹·광고·키워드의 실제 저장 내용과 상태를 다시 읽는다. 누락·조회 실패를 입력 내용으로 대신하지 않는다.

### 광고 조회·수정

`/workspaces/:workspaceId/campaigns`에서 우리 서비스가 생성한 광고그룹·검색 광고를 조회하고 수정한다. `GET .../campaigns/managed`는 등록 계정과 연결된 생성 기록 목록, `GET .../campaigns/managed/:creationRequestId`는 Google 최신 내용·일시중지 상태·버전 해시·미확정 수정 요청을 반환한다. 생성한 적이 없는 외부 광고그룹의 임의 수정은 지원하지 않는다.

`POST .../campaigns/managed/:creationRequestId/updates`는 `requestId`, 조회된 `version`, 전체 `searchAd`, `keywordRemovalConsent`만 받는다. Workspace owner/admin/marketer, 유효 구독, Google이 확인한 테스트 광고주 계정, 캠페인·그룹·광고·키워드 모두 PAUSED인 경우에만 허용한다. 일일 예산이나 자원 ID를 입력받지 않는다. 광고그룹 이름·CPC 입찰가, 광고 제목·설명·URL과 키워드를 단일 `partialFailure=false` 요청으로 변경하면서 캠페인·그룹·광고·새 키워드를 PAUSED로 설정한다. 키워드 텍스트/검색 유형은 직접 수정할 수 없으므로 변경된 항목은 제거 후 새로 만든다. 기존 키워드 제거가 발생하면 명시적인 동의가 필수다.

수정 기록은 `google_ads_campaign_updates`에 별도로 저장한다. 기존 생성 입력·요청 해시·최초 키워드 식별자는 덮어쓰지 않고 현재 키워드 포인터와 관리 revision만 갱신한다. DB 행 락·고유 인덱스로 중복/동시 요청을 막고, 버전 충돌은 409로 거절한다. Google 쓰기 전 다시 읽어 변경을 검사하지만 Google API와 DB를 아우르는 트랜잭션 또는 외부 콘솔 변경에 대한 완전한 CAS를 보장하지는 않는다. 응답 유실·저장 실패는 unknown으로 잠그며 재전송하지 않는다. `GET .../campaigns/updates/:requestId`로 상태를 확인하고 미확정 결과는 운영자가 대조해야 한다.

광고 화면의 계정 라벨은 ‘연결된 계정’으로 표시한다. 표시용 테스트 배지는 제거했지만 서버의 테스트 전용 쓰기 제한은 유지한다. 계정 미선택 등으로 입력할 수 없는 필드는 회색, 입력 가능한 필드는 흰색으로 표시한다. 실제 Google 자원 이름과 최초 생성 요청의 문구는 데이터이므로 라벨 변경과 별개로 보존한다.

공식 참고: [REST 생성 예제](https://developers.google.com/google-ads/api/rest/examples), [여러 리소스의 단일 변경 요청](https://developers.google.com/google-ads/api/docs/mutating/bulk-mutate), [검색 광고 수정](https://developers.google.com/google-ads/api/docs/responsive-search-ads/mutate-ads).

## 7. 테스트와 빌드

```bash
npm test -- --runInBand src/google-ads
npm test -- --runInBand
npm run build
node test/google-ads-campaign-concurrency.integration.js
```

현재 단위 테스트는 다음을 검증한다.

- 토큰 암호화와 복호화
- 변조된 암호문 차단
- Redis OAuth state TTL 저장
- OAuth state 1회 소비
- MCC 하위 광고계정 조회와 `login-customer-id` 설정
- Google에서 검증한 광고계정 데이터만 저장
- 광고계정 등록 전 Entitlement 검사

## 8. 운영 전 추가 작업

- 실제 Google OAuth 동의 후 광고계정 조회와 등록 E2E 검증
- 연결 해제 및 재인증 API 추가
- 운영 Google OAuth 앱 검증과 개인정보처리방침 준비
- OAuth 클라이언트가 속한 Cloud 프로젝트의 운영 API 접근 권한 확인
- API 호출 Rate Limit과 감사 로그 추가
- `synchronize: true`를 끄고 DB Migration으로 스키마 변경 적용
- 실제 테스트 계정으로 통합 테스트 수행

## 9. 공식 문서

- [Google Ads OAuth 멀티 사용자 인증](https://developers.google.com/google-ads/api/docs/oauth/multi-user-authentication)
- [REST 인증과 요청 헤더](https://developers.google.com/google-ads/api/rest/auth)
- [접근 가능한 Customer 조회](https://developers.google.com/google-ads/api/reference/rpc/v25/CustomerService/ListAccessibleCustomers)
- [Google Ads Search](https://developers.google.com/google-ads/api/reference/rpc/v25/GoogleAdsService/Search?transport=rest)
- [개발자 토큰](https://developers.google.com/google-ads/api/docs/api-policy/developer-token)
