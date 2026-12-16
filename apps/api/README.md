# Ads Tech Backend

NestJS API using PostgreSQL, TypeORM, JWT, Redis-backed sessions, and OAuth2.

## Local setup

Follow the [workspace setup](../../README.md) first. Run these commands from
`apps/api` to work on the API alone.

```bash
pnpm dev
```

The API listens on `http://localhost:8000` by default. OAuth callbacks create a
short-lived, single-use handoff code in Redis and redirect to
`FRONTEND_URL/api/auth/oauth/callback`. The frontend exchanges that code
server-to-server and sets its own HttpOnly access and refresh-token cookies, so
the frontend and API can use unrelated domains.

## Authentication

Local authentication:

- `POST /auth/signup`
- `POST /auth/login`
- `POST /auth/refresh`
- `POST /auth/logout` (Bearer token required)
- `POST /auth/logout-all` (Bearer token required)
- `GET /auth/me` (Bearer token required)

OAuth2 entry points:

- `GET /auth/oauth/google`
- `GET /auth/oauth/naver`
- `GET /auth/oauth/kakao`
- `POST /auth/oauth/exchange` (single-use code exchange)

Register these callback URLs in each provider console:

```text
http://localhost:8000/auth/oauth/google/callback
http://localhost:8000/auth/oauth/naver/callback
http://localhost:8000/auth/oauth/kakao/callback
```

Set the matching client ID and secret values in `.env.dev`. Kakao's client
secret is optional when that feature is disabled in the Kakao console.

Access tokens are JWTs with a short lifetime. Refresh tokens are rotated on
every use, while session state and refresh-token hashes are stored in Redis.
Logging out removes the Redis session and immediately revokes its access token.

## Code and test layout

Keep each integration's services, controllers and DTOs with the feature they
implement. For example, Google Ads splits account discovery, campaigns, ad
groups and reporting into `src/google-ads/{accounts,campaigns,ad-groups,reporting}`.
The Google Ads client handles request URLs, headers and pagination. Shared
report date rules live in `src/ads/reporting`, with provider-specific constraints
kept in each integration.

| Location | Contents |
| --- | --- |
| `src/<feature>/__tests__/*.spec.ts` | Unit and offline HTTP tests next to the code they cover |
| `test/integration/*.integration.js` | Scripts using local PostgreSQL, Redis or the running API |
| `test/e2e/*.e2e-spec.ts` | Nest application tests with a separate Jest configuration |
| `test/fixtures/` | Reusable test data and workspace setup |
| `test/helpers/` | API and database helpers for test scripts |

## Verification

```bash
pnpm build
pnpm lint
pnpm test
pnpm test src/google-ads/campaigns
```

For E2E and integration tests, use disposable local services. Build the API
first for scripts that load modules from `dist`. Start the local API with
`pnpm dev` for the HTTP integration scripts. The API and test process must
use the same DB and Redis settings. The default API URL is
`http://localhost:8000`, configurable with `API_BASE_URL`.

```bash
NODE_ENV=dev pnpm run test:e2e --runInBand
pnpm run test:billing:pipeline
pnpm run test:admin:integration
node test/integration/google-ads-account-creation.integration.js
node test/integration/google-ads-ad-group-creation.integration.js
```

## Database migrations

Use a disposable development database for the server and end-to-end tests.
The NestJS runtime in `src/app.module.ts` enables schema synchronization.
The TypeORM CLI in `src/database/data-source.ts` disables synchronization.
The migration history assumes existing base tables. Review the target database
and pending changes before running a migration.

```bash
pnpm run migration:show
pnpm run migration:generate src/database/migrations/DescribeChange
pnpm run migration:run
pnpm run migration:revert
```
