# Cloudflare deployment plan

## Deployment topology

WebScope AI is split into two independent Cloudflare services:

1. **Dashboard — Cloudflare Pages static export** from `apps/dashboard/out`.
2. **API — Cloudflare Worker** from `apps/worker/src/index.ts`, with Cloudflare D1 binding.

This is deliberate: the current dashboard is a client-side application and does not require Next.js server rendering, API routes or server actions. Its Next.js build is configured with `output: "export"`. When the dashboard later needs server-side rendering or Next.js server features, reassess Cloudflare's Workers deployment options. Cloudflare currently recommends vinext for new full-stack Next.js on Workers; vinext is in beta, so do a compatibility check before migrating an existing production app.

## Cloudflare Pages dashboard

Create a Pages project from the GitHub repository:

- Repository: `yadukumarshrestha/webscope-ai`
- Production branch: `main`
- Root directory: repository root (`/`)
- Build command: `pnpm install --no-frozen-lockfile && pnpm --filter @webscope/dashboard build`
- Build output directory: `apps/dashboard/out`
- Node version: `22.19.0` or newer.
- Environment variable: `NEXT_PUBLIC_API_BASE_URL=https://YOUR_API_HOST`

Set the exact deployed Pages custom origin (for example `https://app.example.com`) as the Worker `DASHBOARD_ORIGIN`.

## Cloudflare Worker and D1

1. Create a D1 database in the user's Cloudflare account.
2. Replace `REPLACE_WITH_D1_DATABASE_ID` in `apps/worker/wrangler.toml` with the real D1 ID.
3. Deploy the API Worker from the `apps/worker` directory using Wrangler 4.
4. Configure a custom API hostname on the Worker (for example `api.example.com`).
5. Protect the API hostname with a Cloudflare Access application and identity provider. Configure `CF_ACCESS_TEAM_DOMAIN` and `CF_ACCESS_AUD` to match that API Access application.
6. Keep the dashboard and API on subdomains of the same registrable domain where possible, and keep `DASHBOARD_ORIGIN` as an exact origin. Cross-origin requests use browser credentials and strict CORS.
7. Apply D1 migrations in order after reviewing the remote database:

```sh
pnpm --filter @webscope/worker exec wrangler d1 migrations apply webscope-ai-db --remote
```

Take a backup first if a remote database contains any data. The migration history is in `database/migrations`.

## Worker variables and secrets

Set non-secret Worker variables:

- `APP_ENV=production`
- `DASHBOARD_ORIGIN=https://app.example.com`
- `CF_ACCESS_TEAM_DOMAIN=YOUR_TEAM.cloudflareaccess.com`
- `CF_ACCESS_AUD=YOUR_API_ACCESS_APPLICATION_AUD`
- `GOOGLE_CLIENT_ID=YOUR_WEB_OAUTH_CLIENT_ID`
- `GOOGLE_REDIRECT_URI=https://api.example.com/api/v1/oauth/google/callback`
- `CLOUDFLARE_ACCOUNT_ID=YOUR_CLOUDFLARE_ACCOUNT_ID`
- `ENABLE_LIVE_CRAWLER=false` (default; change to `true` only after accepting provider pricing and completing egress/SSRF review)

Set secrets separately with Wrangler; never commit these values:

```sh
pnpm --filter @webscope/worker exec wrangler secret put GOOGLE_CLIENT_SECRET
pnpm --filter @webscope/worker exec wrangler secret put TOKEN_ENCRYPTION_KEY
pnpm --filter @webscope/worker exec wrangler secret put BROWSER_RUN_API_TOKEN
```

Generate a 32-byte unpadded base64url AES-GCM key using the command in [Google Search Console setup](GOOGLE-SEARCH-CONSOLE.md). Back it up securely outside GitHub; do not rotate it without a planned token re-encryption process.

## Live crawler configuration

The optional live crawler uses Cloudflare Browser Run's asynchronous `/crawl` API. Create a custom Cloudflare API token with the **Browser Run - Edit** permission and store it as the Worker secret `BROWSER_RUN_API_TOKEN`. Set the account identifier as `CLOUDFLARE_ACCOUNT_ID`.

The API only accepts a crawl for a registered website whose DNS TXT ownership status is verified. It uses the registered canonical URL, static HTML mode (`render: false`), a maximum of 10 pages per job, no external links or subdomains, and `crawlPurposes: ["search"]` with `contentUse: "reference"`. WebScope imposes an account-wide maximum of three jobs in a rolling 24-hour window and one job per website every six hours. The Dashboard defaults to five pages per job.

Cloudflare Browser Run starts each crawl asynchronously; the Dashboard polls its job status and fetches records when complete. Crawl output includes per-origin robots diagnostics. Browser Run discovers from links and sitemaps according to its `source` setting and handles its own robots/content-signal enforcement. WebScope does not crawl customer pages with a raw Worker `fetch()`, and it does not store the raw HTML response after extracting the page signals and findings.

Workers Free currently allows five crawl jobs per day and up to 100 pages per crawl; WebScope's lower limits apply. Free-plan browser-hour quotas and future billing for `render: false` after its beta can change, so check current Cloudflare limits and pricing before enabling production crawls. See [Cloudflare Browser Run crawl documentation](https://developers.cloudflare.com/browser-run/quick-actions/crawl-endpoint/) and [limits](https://developers.cloudflare.com/browser-run/limits/).

The live crawler is disabled by default. It requires the explicit `ENABLE_LIVE_CRAWLER=true` opt-in in addition to the account ID, token permission and deployment settings. Keep it false until provider pricing and egress/SSRF protections have been reviewed. Before public multi-tenant launch, review the provider's egress/SSRF protections, abuse limits, privacy terms and retention behavior. DNS verification does not prove that a site is safe to crawl.

## Google OAuth configuration

Create a Google OAuth web application client, enable the Google Search Console API and add the exact callback URL listed above. Configure allowed OAuth test users until the consent screen is ready for production. The only scope requested by the code is:

`https://www.googleapis.com/auth/webmasters.readonly`

See [Google Search Console setup](GOOGLE-SEARCH-CONSOLE.md).

## Pre-launch checklist

- [ ] Pages static export built and served from its custom domain.
- [ ] Browser Run account ID and dedicated `Browser Run - Edit` API token configured in Worker vars/secrets.
- [ ] Worker deployed to a custom API hostname.
- [ ] Cloudflare Access application protects the API hostname and the expected identity can sign in.
- [ ] Access JWT assertion is verified by the Worker.
- [ ] D1 migrations 0001–0008 are applied remotely and checked.
- [ ] Workspace create/list and cross-tenant denial tested with two separate identities.
- [ ] Site registration and DNS TXT verification tested on a domain you control.
- [ ] Google OAuth consent, callback, property selection and Search Analytics read tested end-to-end.
- [ ] Dashboard browser requests succeed with the exact CORS origin and Access session.
- [ ] Worker secrets and encryption-key backup verified.
- [ ] Rate limits, audit logging, retention/deletion, quotas and incident monitoring reviewed.

**Do not enable public multi-tenant website crawling yet.** The optional Browser Run adapter is implemented and requires DNS TXT ownership, fixed provider endpoints, provider-side robots/content-signal controls and strict per-site/account quotas. Complete an independent review of provider egress/SSRF protections, domain rebinding/redirect handling, abuse controls, privacy and data retention before opening it to untrusted public users.

This repository has not been deployed to a Cloudflare account. Cloudflare account access, D1 ID, Access application identifiers and Google OAuth credentials must be supplied/configured before any production deployment.
