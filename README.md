# WebScope AI

Universal, read-only SEO intelligence for websites of any stack.

WebScope AI is designed for multi-site workspaces. It combines technical SEO crawling, Google Search Console insights, keyword and competitor research, GEO/AEO observations, indexing checks and actionable strategy reports.

## Principles

- **Website-agnostic:** analyze public websites built with PHP, WordPress, Laravel, Next.js, React, Shopify or static HTML.
- **Read-only by default:** the crawler makes public HTTP requests only. It never logs into a CMS or writes to a customer's website or database.
- **Evidence-first:** distinguish measured data, sampled observations, recommendations and unavailable integrations. Never fabricate rankings or search metrics.
- **Free-tier-first:** core technical checks run without an AI key. Paid providers are opt-in and disabled by default.
- **Multi-site:** each workspace can register multiple websites and connect its own Search Console properties.

## Repository layout

- `apps/dashboard` — Next.js + TypeScript web dashboard.
- `apps/worker` — Cloudflare Worker API (Hono) and scheduled task entrypoint.
- `packages/core` — shared types and safe URL utilities.
- `database` — Cloudflare D1 schema and migrations.
- `docs` — architecture, security and roadmap.

## Local development

Requirements: Node.js 20+, pnpm 9+.

```bash
corepack enable
pnpm install
pnpm dev
```

The dashboard runs on port 3000. The API Worker runs locally on port 8787 when started with `pnpm dev:worker`.

Copy `.env.example` to `.env.local` for local-only configuration. The dashboard can be explored without provider credentials; integrations remain disconnected until configured.

## Cloud deployment (planned)

- Dashboard: Cloudflare Pages or Workers static assets.
- API and scheduled jobs: Cloudflare Workers.
- Database: Cloudflare D1.
- Optional object storage: Cloudflare R2.
- Optional browser research: provider adapter, disabled until explicitly configured.

Do not deploy a public multi-tenant instance until authentication, rate limits, origin protections and SSRF controls are configured. See [Security](docs/SECURITY.md).

## Current status

This repository contains the initial foundation and architecture. Provider integrations, authenticated workspace management and production deployment are not yet implemented. See [ROADMAP.md](ROADMAP.md).

## License

MIT. See [LICENSE](LICENSE).
