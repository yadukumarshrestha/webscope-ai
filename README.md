# WebScope AI

Universal, read-only SEO intelligence for websites of any stack.

WebScope AI is designed for multi-site workspaces. It combines technical SEO analysis, Google Search Console insights, keyword and competitor research, GEO/AEO observations, indexing checks and actionable strategy reports.

## Principles

- **Website-agnostic:** analyze public websites built with PHP, WordPress, Laravel, Next.js, React, Shopify or static HTML.
- **Read-only by default:** the platform never logs into a customer's CMS or writes to a customer's website or database.
- **Evidence-first:** distinguish measured data, sampled observations, recommendations and unavailable integrations. Never fabricate rankings or search metrics.
- **Free-tier-first:** core technical checks run without an AI key. Paid providers are opt-in and disabled by default.
- **Multi-site:** each workspace can register multiple websites and connect its own Search Console properties.

## Repository layout

- `apps/dashboard` — Next.js + TypeScript responsive dashboard, workspace management, live crawl controls, GSC reports, research and approvals.
- `apps/worker` — Cloudflare Worker API (Hono), Access JWT verification, tenant-scoped APIs, Browser Run adapter and Google Search Console integrations.
- `apps/worker/src/crawl-utils.ts` — robots, sitemap and HTML signal parsers.
- `packages/core` — deterministic HTML SEO analysis and safe URL normalization.
- `database` — Cloudflare D1 schema and migrations.
- `docs` — architecture, security, authentication, GSC and roadmap.

## Local development

Requirements: Node.js 22.19+, pnpm 9+.

```bash
corepack enable
pnpm install
pnpm dev
```

The dashboard runs on port 3000. The API Worker runs on port 8787 when started with `pnpm dev:worker`.

Copy `.env.example` for the dashboard and `apps/worker/.dev.vars.example` to `apps/worker/.dev.vars` for local Worker configuration. Protected routes fail closed until Cloudflare Access and D1 are configured. Do not create a development bypass that disables production authentication.

## Cloud deployment (not yet deployed)

- Dashboard: Cloudflare Pages or Workers static assets.
- API and scheduled jobs: Cloudflare Workers.
- Database: Cloudflare D1.
- Optional object storage: Cloudflare R2.
- Optional live crawling: Cloudflare Browser Run adapter, disabled until account/token settings are configured.

See [Authentication and Workspaces](docs/AUTHENTICATION-AND-WORKSPACES.md), [Google Search Console](docs/GOOGLE-SEARCH-CONSOLE.md), [Site Ownership Verification](docs/SITE-OWNERSHIP-VERIFICATION.md), [Technical SEO Engine](docs/TECHNICAL-SEO-ENGINE.md), [Research and Approvals](docs/RESEARCH-GEO-APPROVALS-AGENTS.md), [Cloudflare Deployment](docs/CLOUDFLARE-DEPLOYMENT.md), and [Security](docs/SECURITY.md).

## Current status

Implemented in the repository:
- Initial multi-site dashboard and API foundation.
- Deterministic HTML snapshot SEO analyzer and automated test cases.
- Browser-only local HTML audit panel for manual snapshots; HTML files are never uploaded.
- Cloudflare Access JWT verification for protected API routes.
- Verified user identity synchronization and workspace membership enforcement.
- Workspace create/list/detail APIs; workspace-scoped website registration and listing.
- DNS TXT site ownership challenge generation and rate-limited verification through a fixed DoH resolver.
- Optional Cloudflare Browser Run async crawl adapter for verified sites, robots-aware sitemap/link discovery, crawl job history and stored page-level findings.
- Browser Run limits: maximum 10 pages per audit, three jobs per rolling day and one audit per site every six hours.
- Google URL Inspection read-only API, inspection history and per-site request quota.
- Daily D1-backed GSC query snapshots via a 01:00 UTC Cron Trigger, capped to 15 sites/trigger and sharing the four-run daily site quota.
- Keyword Lab manual entries with heuristic intent; source attribution is saved and search volume is not fabricated.
- Public competitor domain registry (registration only, not automated benchmarking).
- Manual sampled GEO/AEO observations with explicit observed / not observed / not tested labels.
- Recommendation drafts, submit/review approval transitions and event history; approvals never write to customer sites.
- Ten deterministic evidence-agent modules that aggregate saved WebScope data and return needs-data when source data is missing.
- Dashboard live crawl controls, URL indexing inspection, keyword/competitor forms, GEO/AEO sample logging, approvals and evidence-agent workbench.
- Responsive dashboard flow for Access sign-in, workspace setup and site registration.
- Google Search Console read-only OAuth flow using state + PKCE.
- AES-GCM encrypted Google credential storage in D1; refresh-token refresh support.
- Search Console property listing/selection, on-demand Search Analytics queries, saved report snapshots and daily scheduled sync.
- GSC sync history and trend snapshots with 5-minute cooldown, four-run daily cap, 1,000-row snapshot limit and 90-day retention.
- GSC query-to-keyword import with saved clicks, impressions, CTR and average-position metrics; no fabricated search volume.
- Workspace email-bound invitations, role management and invitation revocation.
- Append-only security audit log, 365-day deletion guard and scheduled maintenance cleanup.
- Owner/admin workspace JSON export with credentials, DNS verification tokens, invitation hashes and provider secrets excluded; 500-row/table cap with truncation flag.
- Repeatable English, Nepali and Hindi GEO/AEO prompt sets linked to manually sampled observations.
- Local answer-readiness/entity evidence analysis; not a global answer-engine ranking.
- Dashboard static export configuration for Cloudflare Pages; API remains a separate Worker.
- Dashboard property picker, saved query reports and local HTML snapshot audit panel.
- CI workflow applies all local D1 migrations, runs tests, typechecks workspaces, builds the dashboard and verifies the Pages export artifact.

Not implemented or not verified yet:
- Actual Cloudflare Access application, Google OAuth client, D1 database and Worker deployment configuration.
- Production login and GSC OAuth end-to-end verification.
- Live Browser Run end-to-end verification in a configured Cloudflare account and independent review of provider egress/SSRF and redirect protections.
- Broader GSC trend comparisons and coverage alerts beyond the current saved query-row snapshots.
- Keyword volume/difficulty data provider and automated public competitor comparison/content-gap analysis.
- Repeatable multi-region/prompt GEO/AEO sampling and stronger evidence capture.
- URL Inspection is indexed-version-only; live URL testing, sitemap mutation and indexing request writes are not implemented.
- Durable async queues, LLM model routing, autonomous research schedules, Telegram/notifications and agent approval-to-patch export.
- Account-level user-data deletion/export, global per-user/workspace abuse controls, and independent production security review. Workspace-level export is available to owners/admins.
- Actual Cloudflare Access, D1, Worker, Pages custom-domain and Google OAuth configuration; production sign-in and integration tests.

This is not yet a production-deployed service. Never configure it to modify the SabdaSansar PHP website, Admin panel or database.

## License

MIT. See [LICENSE](LICENSE).
