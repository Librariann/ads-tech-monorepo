# NAVER Search Ads: Reporting and Paused Management

## Scope

Connect an existing NAVER Search Ads account to a workspace using its API Customer ID, access license (API key), and Secret Key. This is separate from NAVER Login and NAVER performance display advertising (GFA). A unified NAVER Ads UI account number is not necessarily the API Customer ID.

Reporting calls `GET /ncc/campaigns` and `GET /stats` at `https://api.searchad.naver.com`. Separate paused management supports campaign/adgroup/keyword creation and budget/bid updates, as documented below. It cannot create advertiser accounts or advertisement creatives, register payment methods, recharge Bizmoney, delete resources, or enable delivery. API credentials may have broader provider permissions; these restrictions are enforced by our implementation, not a claimed provider scope.

## Configuration

- Set a dedicated server-only `NAVER_ADS_TOKEN_ENCRYPTION_KEY`: a base64-encoded 32-byte random key.
- Generate with `openssl rand -base64 32` and store in the deployment secret manager. Never use a provider API key as an encryption key.
- The local `.env.dev` key is ignored by Git. Keep it stable: replacing it without re-encrypting existing records requires re-entering each account's API credentials.
- No NAVER provider key belongs in `NEXT_PUBLIC_*`, source control, URLs, logs, or chat.
- The service uses the existing `ad_platform_connections` and `ad_accounts` tables and `naver_ads` platform value. No new migration is required.

## Endpoints

All routes are under `/workspaces/:workspaceId/integrations/naver`. JWT and workspace membership are required.

| Method | Route | Access |
| --- | --- | --- |
| GET | `configuration` | Workspace members; boolean only |
| GET | `accounts` | Workspace members; safe metadata only |
| POST | `accounts` | Owner/admin with an active subscription and an available shared account slot |
| GET | `report` | Workspace members; registered active account only |

Register with `{ customerId, name, apiKey, secretKey }`. An actual campaign-list GET validates credentials even if the account has no campaigns. Credentials are AES-256-GCM encrypted together, bound with AAD to workspace ID and Customer ID. The encrypted bundle uses the shared connection entity's hidden `access_token_ciphertext` column; the field is never serialized.

Provider validation occurs before locks. Registration then locks the workspace in a PostgreSQL transaction, checks the all-platform account quota, and upserts the connection/account pair. Retrying a registration or rotating credentials preserves both IDs and does not consume another slot. Failed validation or a quota rejection does not leave credential records behind.

Reports use internal `accountId` and optional paired `dateFrom`/`dateTo` (`YYYY-MM-DD`). Default: the latest 30 days including today in Seoul. Maximum: 31 inclusive days; future dates are rejected. All account and connection lookups include workspace and platform ownership checks.

Campaign listing uses cursor pagination (100 per page), includes paused and zero-delivery campaigns, and fails instead of silently truncating above 1,000 campaigns. Stats are fetched in batches of 50 with `timeIncrement=allDays` under a shared 30-second deadline. All outbound requests are GET, fixed-host HTTPS, no redirects, max 2 MiB response and 15 seconds per request.

`salesAmt` is cost in KRW **including VAT**, not micros. Integer amounts/counts are returned as decimal strings and summed with BigInt. Unsafe JSON numbers are rejected instead of rounded. Missing metric rows render as null, not fabricated zero; totals are null when incomplete. An empty campaign list has zero totals. Totals describe returned campaigns, not necessarily every historical account charge.

## Verification

```sh
pnpm exec jest --runInBand naver-ads
node test/integration/naver-ads-connections.integration.js
pnpm exec tsc --noEmit --incremental false
```

The PostgreSQL test requires a localhost database, creates isolated fixture users/workspaces, and cleans up only those fixtures. It replaces NAVER with an offline read-only fixture: it does not verify live provider credentials or advertising delivery.

## Official References

- [Search Ads API documentation](https://naver.github.io/searchad-apidoc/)
- [Official authentication and stats sample](https://github.com/naver/searchad-apidoc/blob/master/python-sample/examples/ad_management_sample.py)
- [Official HMAC helper](https://github.com/naver/searchad-apidoc/blob/master/python-sample/examples/signaturehelper.py)
- [Campaign schema and pagination](https://github.com/naver/searchad-apidoc/blob/gh-pages/assets/json/ncc-heroes-ncc.json)
- [Stats schema, KST periods, VAT-inclusive cost](https://github.com/naver/searchad-apidoc/blob/gh-pages/assets/json/ncc-report.json)

## Paused Campaign Management

The `/management` API beneath the same workspace integration base provides campaign, business-channel, adgroup, keyword, and operation-status reads for workspace members. `POST /management/operations` is owner/admin only, rechecks membership and active subscription in a database transaction, and accepts an exact request:

```json
{"requestId":"UUID-v4","accountId":"internal-account-id","action":"create_campaign","payload":{"name":"Campaign name","dailyBudget":"1000"}}
```

Supported actions:

| Action | Payload |
| --- | --- |
| `create_campaign` | `name`, `dailyBudget` |
| `budget_campaign` | `campaignId`, `dailyBudget` |
| `create_adgroup` | `campaignId`, `name`, `bidAmt`, `pcChannelId`, `mobileChannelId` |
| `bid_adgroup` | `campaignId`, `adgroupId`, `bidAmt` |
| `create_keyword` | `campaignId`, `adgroupId`, `keyword`, `bidAmt` |
| `bid_keyword` | `campaignId`, `adgroupId`, `keywordId`, `bidAmt` |

Only Powerlink `WEB_SITE` campaigns/adgroups are editable. Creates always send `userLock: true`; existing targets and parents must already explicitly have `userLock: true`. Updates only change the documented budget/bid field; no enable, delete, full replacement, or payment endpoint exists. Read-back verifies identity, intended values, parent ownership, type, and paused flags. Any unverified write outcome stays unknown rather than being reported successful. Existing active resources can be viewed but cannot be edited here. Budget range is conservatively 70–1,000,000,000 KRW; bids 70–100,000 KRW, both in 10 KRW steps.

Adgroup creation requires existing account-owned `SITE` business channels. An empty account without a registered website can create a campaign but must register a business channel in NAVER Ads before creating an adgroup. The integration does not invent channel IDs, create websites, request ad approval, or create ad creatives.

Each mutation has one durable `naver_ads_operations` row with workspace/account/actor, UUID-v4 request ID, canonical SHA-256 intent hash, status, and sanitized result. Credential values and raw input payloads are never stored in this journal. A PostgreSQL workspace/account lock serializes claims; a unique workspace/request key prevents repeated dispatch and a partial unique account index blocks all other writes while one operation is pending or unknown. Identical request replay returns the recorded state; changed intent with the same key is a conflict.

NAVER writes are external side effects and cannot participate in the PostgreSQL transaction. Provider validation and dispatch happen outside DB locks; a second DB write finalizes success/failure. There is no cross-system atomicity claim. Timeout, malformed success, failed read-back, process crash, or lost finalization can leave an unknown operation. Unknown operations **must not be resent**, even under a new key. `GET /management/operations/:requestId` and `GET /management/pending?accountId=...` only read/expire status; neither dispatches a provider write. Pending records older than five minutes become unknown, not retryable. An operator must reconcile the actual NAVER state before resolving an unknown operation; there is no unsafe client-side reset endpoint.

Production deployments must run migration `1793793600000-AddNaverAdsOperations.ts`. Local development currently uses the existing application `synchronize` setting. The migration rollback refuses to delete a nonempty operation journal.

Additional verification:

```sh
node test/integration/naver-ads-management.integration.js
pnpm exec jest --runInBand src/naver-ads/management naver-ads-operation-schema
```

The PostgreSQL fixture uses a provider double and verifies dispatch/idempotency, conflicts, roles, tenant isolation, unresolved uniqueness, and stale recovery. It does not create real NAVER resources.
