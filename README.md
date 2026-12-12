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

- `apps/dashboard` — Next.js + TypeScript web dashboard.
- `apps/worker` — Cloudflare Worker API (Hono), authentication and workspace/site endpoints.
- `packages/core` — shared types and deterministic HTML SEO analysis.
- `database` — Cloudflare D1 schema and migrations.
- `docs` — architecture, security, authentication and roadmap.

## Local development

Requirements: Node.js 20+, pnpm 9+.

```bash
corepack enable
pnpm install
pnpm dev
```

The dashboard runs on port 3000. The API Worker runs on port 8787 when started with `pnpm dev:worker`.

Copy `.env.example` to `.env.local` for local-only configuration. Protected API routes intentionally fail closed until Cloudflare Access and D1 are configured. To run the app locally, you still need a valid Access assertion or a dedicated local identity-test setup; do not disable production authentication to make local development easier.

## Cloud deployment (not yet deployed)

- Dashboard: Cloudflare Pages or Workers static assets.
- API and scheduled jobs: Cloudflare Workers.
- Database: Cloudflare D1.
- Optional object storage: Cloudflare R2.
- Optional browser research: provider adapter, disabled until explicitly configured.

See [Authentication and Workspaces](docs/AUTHENTICATION-AND-WORKSPACES.md), [Technical SEO Engine](docs/TECHNICAL-SEO-ENGINE.md), and [Security](docs/SECURITY.md).

## Current status

Implemented in the repository:
- Initial multi-site dashboard and API foundation.
- Deterministic HTML snapshot SEO analyzer and core test cases.
- Cloudflare Access JWT verification middleware for protected API routes.
- User identity synchronization and workspace membership enforcement.
- Workspace creation/list/detail endpoints and workspace-scoped site registration/listing.
- D1 migration for identity records and membership lookup index.
- GitHub Actions test/typecheck workflow (execution status should be checked in Actions).

Not implemented or not verified yet:
- Cloudflare Access application setup and live login.
- Remote D1 database creation/migration and Worker deployment.
- Full end-to-end auth/workspace tests against a real D1 database.
- DNS/IP-safe live crawler, Google Search Console OAuth, keyword research, GEO/AEO, browser agent and autonomous scheduling.

This is not yet a production-deployed service. Never configure it to modify the SabdaSansar PHP website, Admin panel or database.

## License

MIT. See [LICENSE](LICENSE).
