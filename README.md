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

- `apps/dashboard` — Next.js + TypeScript dashboard, Access connection flow, workspace and site management.
- `apps/worker` — Cloudflare Worker API (Hono), Access JWT verification, workspace/site authorization and Google Search Console API.
- `packages/core` — shared types and deterministic HTML SEO analysis.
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
- Optional browser research: provider adapter, disabled until explicitly configured.

See [Authentication and Workspaces](docs/AUTHENTICATION-AND-WORKSPACES.md), [Google Search Console](docs/GOOGLE-SEARCH-CONSOLE.md), [Site Ownership Verification](docs/SITE-OWNERSHIP-VERIFICATION.md), [Cloudflare Deployment](docs/CLOUDFLARE-DEPLOYMENT.md), [Technical SEO Engine](docs/TECHNICAL-SEO-ENGINE.md), and [Security](docs/SECURITY.md).

## Current status

Implemented in the repository:
- Initial multi-site dashboard and API foundation.
- Deterministic HTML snapshot SEO analyzer and automated test cases.
- Browser-only local HTML audit panel for manual snapshots; HTML files are never uploaded.
- Cloudflare Access JWT verification for protected API routes.
- Verified user identity synchronization and workspace membership enforcement.
- Workspace create/list/detail APIs; workspace-scoped website registration and listing.
- DNS TXT site ownership challenge generation and rate-limited verification through a fixed DoH resolver.
- Responsive dashboard flow for Access sign-in, workspace setup and site registration.
- Google Search Console read-only OAuth flow using state + PKCE.
- AES-GCM encrypted Google credential storage in D1; refresh-token refresh support.
- Search Console property listing/selection, on-demand Search Analytics queries and saved report snapshots.
- GSC sync history with 5-minute cooldown, four-run daily cap, 1,000-row snapshot limit and 90-day retention.
- Dashboard static export configuration for Cloudflare Pages; API remains a separate Worker.
- Dashboard property picker, saved query reports and local HTML snapshot audit panel.
- CI workflow applies all local D1 migrations, runs tests, typechecks workspaces, builds the dashboard and verifies the Pages export artifact.

Not implemented or not verified yet:
- Actual Cloudflare Access application, Google OAuth client, D1 database and Worker deployment configuration.
- Production login and GSC OAuth end-to-end verification.
- Live-site crawler with DNS/IP-safe egress and redirect validation.
- Automated scheduled GSC synchronization and trend aggregations across saved snapshots.
- Keyword research, public competitor intelligence, GEO/AEO, indexing workflow, browser agent and autonomous scheduling.
- Production security review, workspace invitations, global account/workspace quotas, audit logs and user-data deletion controls (GSC snapshots have a limited per-site quota and 90-day retention).

This is not yet a production-deployed service. Never configure it to modify the SabdaSansar PHP website, Admin panel or database.

## License

MIT. See [LICENSE](LICENSE).
