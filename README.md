# Ads Tech

GrowdoAds의 Next.js 웹과 NestJS API를 한 Git 저장소에서 관리합니다. pnpm이 패키지를 연결하고 Turborepo가 개발 서버, 빌드, 타입 검사, 테스트를 실행합니다.

| 경로 | 패키지 | 역할 |
| --- | --- | --- |
| [apps/web](apps/web) | `web` | Next.js 웹 및 API 프록시, 기본 포트 3000 |
| [apps/api](apps/api) | `api` | NestJS API, 기본 포트 8000 |
| [packages/contracts](packages/contracts) | `@ads/contracts` | 두 앱이 함께 사용하는 Google Ads 리포트 응답 타입 |

## 로컬에서 시작하기

Node.js 24와 pnpm 10.34.10을 기준으로 합니다. pnpm이 없다면 아래 명령의 `pnpm`을 `npx --yes pnpm@10.34.10`으로 바꿔 실행할 수 있습니다. PostgreSQL과 Redis를 새로 띄우려면 Docker Compose가 필요합니다.

저장소 루트에서 처음 한 번 실행합니다.

```sh
pnpm install --frozen-lockfile
cp -n apps/api/.env.example apps/api/.env.dev
cp -n apps/web/.env.example apps/web/.env.local
pnpm infra:up
pnpm dev
```

[웹](http://localhost:3000)과 [API](http://localhost:8000)를 함께 실행합니다. 다음부터는 DB와 Redis가 실행 중이면 `pnpm dev`만 사용합니다. 앱은 Ctrl+C로 종료하고 로컬 인프라는 `pnpm infra:down`으로 정지합니다. Compose는 프로젝트별 볼륨을 사용합니다. 이전 백엔드의 볼륨을 자동으로 이전하지 않습니다.

- 기존 개발용 DB와 Redis를 사용한다면 `pnpm infra:up`을 생략하고 API 환경 파일의 `DB_*`, `REDIS_URL`을 확인합니다.
- **DB 주의** — 현재 [NestJS 설정](apps/api/src/app.module.ts)은 시작 시 `synchronize: true`로 테이블을 변경할 수 있습니다. 로컬에서는 별도 개발 DB를 사용하세요. [TypeORM CLI](apps/api/src/database/data-source.ts)는 이 옵션을 끕니다. 마이그레이션은 기존 기본 테이블을 전제로 하며 루트의 빌드와 개발 명령은 마이그레이션을 실행하지 않습니다.
- 웹의 `AUTH_API_URL`이 API를 가리키고 API의 `FRONTEND_URL`이 웹을 가리켜야 합니다. OAuth와 광고 매체별 연동에는 각 서비스의 개발용 설정이 필요합니다. 실제 환경 파일은 Git에서 제외됩니다.

## 자주 쓰는 명령

| 명령 | 동작 |
| --- | --- |
| `pnpm dev --filter=web` | 웹만 실행 |
| `pnpm dev --filter=api` | API만 실행 |
| `pnpm build` | 공통 타입 검사 후 두 앱 빌드 |
| `pnpm build --filter=api` | 공통 타입 검사 후 API 빌드 |
| `pnpm typecheck` | 세 패키지의 타입 검사 |
| `pnpm lint` | 소스를 자동 수정하지 않고 두 앱 검사 |
| `pnpm test` | API Jest 테스트와 웹 Node 테스트 실행 |
| `PUBLIC_SITE_TEST_URL=http://127.0.0.1:3000 pnpm test` | 실행 중인 웹의 HTTP 테스트까지 포함 |
| `NODE_ENV=dev pnpm --filter api run test:e2e --runInBand` | 개발용 DB에 연결해 API E2E 테스트 실행 |
| `pnpm --filter api migration:show` | API 마이그레이션 적용 상태 확인 |

라이브러리를 추가할 때는 `pnpm --filter web add <패키지명>`처럼 대상을 명시하고 루트의 `pnpm-lock.yaml`을 함께 커밋합니다. 두 앱은 각자의 TypeScript와 ESLint 버전을 유지합니다.

공통 타입은 `import type { GoogleAdsReport } from "@ads/contracts"`와 같이 가져옵니다. 이 패키지에는 런타임 코드가 없습니다. API에서 쓰는 원본 광고 데이터와 화면 표시용 타입은 각각의 앱에 둡니다.

## 독립 배포

기존 Vercel 프로젝트와 Railway API 서비스에서 같은 Git 저장소를 연결할 때 사용할 설정입니다.

| 항목 | Vercel | Railway |
| --- | --- | --- |
| Root Directory | `apps/web` | 저장소 루트 유지 |
| Build Command | `turbo build` | `pnpm exec turbo run build --filter=api` |
| Start Command | Next.js 기본값 | `pnpm --filter api run start:prod` |

- Vercel에서 Root Directory 외부의 소스 포함과 변경 없는 프로젝트 배포 건너뛰기를 활성화합니다. 빌드 환경변수 `SITE_*`와 `AUTH_API_URL`은 웹 빌드 캐시에 반영됩니다.
- Railway의 Watch Paths에는 아래 패턴을 각각 추가합니다. 빌드 시 루트의 Turbo와 각 앱의 개발 의존성도 설치되어야 합니다.

```text
/apps/api/**
/packages/contracts/**
/package.json
/pnpm-lock.yaml
/pnpm-workspace.yaml
/turbo.json
/.nvmrc
```

각 플랫폼의 기존 환경변수, 도메인, OAuth 콜백을 확인합니다. 공통 타입을 바꾸면 두 앱이 독립적으로 배포되므로 API가 전환 중인 웹 버전과도 호환되도록 유지합니다.
