# Meta Ads connection and reporting

## Scope

This first integration connects an existing Facebook/Instagram advertising account
to a GrowdoAds workspace and reads campaigns and performance. It requests
`ads_read`. It does not create advertising accounts, campaigns, ads, or budgets,
and cannot enable delivery or spend money. Meta advertising charges remain with
Meta, separate from the GrowdoAds subscription.

Google Ads integration and its write restrictions are unchanged.

## Local configuration

Create or select the service's app in [Meta for Developers](https://developers.facebook.com/apps/).
Use the Marketing API use case and the login configuration available for that app.
If the app uses Facebook Login for Business, create a configuration with the
required advertising read access and **user access tokens**, and set its
configuration ID below. This phase does not accept system-user tokens. The public
website, privacy policy, and data deletion instructions must match the real service.

Set these **backend-only** variables in `.env.dev` (or the deployment's secret store):

```dotenv
META_APP_ID=
META_APP_SECRET=
META_GRAPH_API_VERSION=
META_REDIRECT_URI=http://localhost:8000/integrations/meta/oauth/callback
META_TOKEN_ENCRYPTION_KEY=
META_LOGIN_CONFIG_ID=
```

- Choose the supported Graph API version displayed for the app, in `vXX.X` format.
  The integration deliberately does not guess the latest version or silently
  fall back to an unversioned API.
- Generate a separate encryption key with `openssl rand -base64 32` and put it in
  `META_TOKEN_ENCRYPTION_KEY`. Keep it stable; replacing it invalidates stored
  credentials. Never commit this value or put it in a `NEXT_PUBLIC_*` variable.
- App ID is public, but App Secret and tokens must stay on the backend. Do not
  paste secrets into chat or the browser URL.
- `META_LOGIN_CONFIG_ID` is optional and belongs to this same app. A login
  configuration must not request unrelated write permissions for this read-only phase.
- Register the exact backend callback as a valid OAuth redirect URI in the Meta
  app's login settings. The frontend dashboard URL is not the callback URI.
- `FRONTEND_URL=http://localhost:3000` controls the return to GrowdoAds.
- Restart the backend after editing environment variables.

For deployment, use the deployed HTTPS callback, for example:

```text
https://adstechbackend-production.up.railway.app/integrations/meta/oauth/callback
```

Register that exact value in Meta too. Confirm Meta's current localhost and login
product settings in the developer dashboard; do not replace HTTPS production
configuration with local development URLs.

## Testing and public access

For initial testing, use an app administrator/developer/tester who has access to
an actual Meta advertising account. A Facebook personal account alone does not
imply ownership of an advertising account. Meta may require accepting app-role
invitations and completing its own authentication checks.

Access to accounts belonging to general SaaS customers depends on the app's
approved permissions/access level and applicable app review/business verification.
Do not treat development-role testing as proof that general users can connect.
Inspect the app dashboard's current requirements for `ads_read` before launch.
Adding `ads_management` and ad creation is a separate future scope and review.

## User flow

1. Workspace owner/admin opens advertising account registration and selects Meta.
2. GrowdoAds checks the active subscription and starts Meta authorization.
3. The user signs in and grants permission on Meta's own site.
4. The backend consumes a 10-minute, one-time Redis state, verifies the user's
   workspace role again, exchanges and validates the token, and encrypts it.
5. The user selects an accessible advertising account to register. The account
   limit is shared with Google Ads and other media. Workspace row locks serialize
   registrations; reconnecting an existing account does not consume another slot.
6. The Meta performance page shows account-specific campaigns, impressions,
   clicks, spend, and reach for the requested period (default last 30 days in the
   advertising account's timezone, maximum 92 days).

Tokens are not assumed to refresh like Google refresh tokens. Expired/revoked
access produces `META_ADS_REAUTH_REQUIRED` and a reconnect action, without logging
the user out of GrowdoAds. Reauthorizing the same external Meta user in a
workspace preserves the connection ID and existing registered account bindings.

## API

Base: `/workspaces/:workspaceId/integrations/meta`

| Method | Path | Access |
| --- | --- | --- |
| GET | `/configuration` | All active workspace members; configured flag and missing variable names only |
| POST | `/oauth/start` | Owner/admin; active subscription |
| GET | `/connections` | Owner/admin |
| GET | `/connections/:id/available-accounts` | Owner/admin |
| POST | `/accounts` | Owner/admin; `{connectionId, externalAccountId}` |
| GET | `/accounts` | All active workspace members |
| GET | `/report?accountId=...&dateFrom=YYYY-MM-DD&dateTo=YYYY-MM-DD` | All active workspace members |

Callback: `GET /integrations/meta/oauth/callback`.
All account/connection IDs are workspace- and platform-scoped. Connections never
return access tokens, ciphertext, or app secrets. Mutating BFF routes require a
same-origin request and strictly validated, size-limited JSON.

## Report semantics

- Campaign metadata is fetched separately from date-filtered insights, retaining
  paused and zero-activity campaigns.
- All provider pages are consumed using bounded cursor pagination. Incomplete,
  malformed, or failed responses are errors, not a successful empty report.
- Spend is a decimal string in the account's currency, not Google micros.
  Campaign budget fields are raw Meta minor-unit strings, not observed spend.
- Integers remain strings to avoid JavaScript precision loss.
- Account totals use account-level insights. Reach is not summed across campaigns,
  because people can overlap. Different currencies are not added together.
- Reports do not claim Google and Meta conversion definitions are interchangeable.
  Conversion/ROAS unification is outside this phase.

## Verification boundary

Automated tests use mocked provider responses to cover OAuth state, authorization,
encrypted storage, reconnects, quota registration, pagination, and report handling.
Without a configured Meta app and the user's account authorization, these tests
do not establish that a live Meta account has been connected. Live connection and
comparison against Meta Ads Manager must be completed with the real app.

```sh
pnpm exec jest --runInBand src/meta-ads
node test/integration/meta-ads-connections.integration.js
node test/integration/meta-ads-state.integration.js
```

The integration scripts permit local PostgreSQL/Redis only. The registration test
creates and removes its own database fixtures; its quota policy is a bounded test
double while the PostgreSQL locks and uniqueness constraints are real. The state
test verifies atomic single-use consumption against Redis and removes its keys.

## Provider references

- [Meta official Marketing API examples](https://www.postman.com/meta/facebook-marketing-api/overview)
- [Meta official Business SDK](https://github.com/meta/facebook-nodejs-business-sdk)
- [Marketing API authorization](https://developers.facebook.com/docs/marketing-api/overview/authorization/)
- [Long-lived user tokens](https://developers.facebook.com/docs/facebook-login/guides/access-tokens/get-long-lived/)
