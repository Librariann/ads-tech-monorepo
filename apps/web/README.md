# GrowdoAds Web

Follow the [workspace setup](../../README.md) first. Run the following commands
from `apps/web` to work on the Next.js app alone.

```sh
pnpm dev
pnpm typecheck
pnpm lint
pnpm test
pnpm build
```

The web app listens on http://localhost:3000. Set `AUTH_API_URL` in
`.env.local` to point the Next.js server to the API. The default is
http://localhost:8000. Set `PUBLIC_SITE_TEST_URL` to the running test server
to include the HTTP tests in `pnpm test`.

See the [public site checklist](docs/google-brand-verification.md) and
[Meta integration](docs/meta-read-only-integration.md) for app-specific setup.
