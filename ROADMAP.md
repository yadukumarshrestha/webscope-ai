# Roadmap

## Phase 1 — Foundation
- [x] Monorepo: Next.js dashboard, Cloudflare Worker API, shared core package.
- [x] Initial D1 multi-workspace/site schema.
- [x] Read-only product boundary and security baseline.
- [x] Cloudflare Access JWT authentication middleware (configuration still required).
- [x] Workspace creation, listing, membership enforcement and role-aware site registration.
- [x] Dashboard account connection, workspace and site registration UI.
- [x] DNS TXT ownership challenge and verification endpoint with per-site retry limit.
- [ ] Workspace invitations and role management.

## Phase 2 — Technical SEO
- [x] Deterministic HTML snapshot analyzer: title, description, H1, language, viewport, canonical, image alt, robots directives, JSON-LD and Open Graph.
- [x] Dashboard local HTML snapshot analysis (browser-only; no file upload).
- [ ] Secure live crawler with DNS/IP validation at request time and redirect re-validation.
- [ ] robots.txt and sitemap discovery.
- [ ] Status-code, internal-link, structured-data and performance checks.
- [ ] Crawl limits, scheduling, persisted findings and report export.

## Phase 3 — Search Console
- [x] Google OAuth code flow using read-only scope, state and PKCE.
- [x] AES-GCM encrypted token storage and access-token refresh.
- [x] Search Console property discovery and explicit property selection.
- [x] Manual Search Analytics sync endpoint (query/page/country/device/date), with saved rows reloadable from D1.
- [x] Manual GSC report snapshot persistence, run history, 5-minute cooldown, four-run daily cap, 1,000-row ceiling and 90-day retention.
- [ ] Production OAuth consent configuration and end-to-end verification.
- [x] Dashboard static export configured for Cloudflare Pages; CI verifies the export output.
- [ ] Cloudflare Pages and Worker production deployment; configuration guide added.
- [x] Manual report snapshots and last-sync monitoring.
- [ ] Scheduled daily syncs and trend visualizations across snapshots.
- [ ] URL Inspection read API and sitemap visibility reports.

## Phase 4 — Research
- [ ] Keyword discovery adapters with source and quota attribution.
- [ ] Public competitor comparisons and content gap analysis.

## Phase 5 — GEO / AEO / content
- [ ] Prompt-set based answer-engine observations.
- [ ] Label sampled, observed, not observed and not tested results.
- [ ] Structured content, entity and answer-readiness checks.

## Phase 6 — Agents and automation
- [ ] Ten task modules: GSC, technical SEO, keyword, competitor, GEO, AEO, content, indexing, browser research and strategy.
- [ ] Queue-based execution; agents are tasks, not permanently running services.
- [ ] Approval center, notifications and scheduled runs.

## Phase 7 — Production readiness
- [ ] Tenant isolation, security review, abuse protection and retention controls.
- [ ] Per-user/workspace/site rate limits, quotas and audit logs.
- [ ] Usage dashboard and hard provider quotas.
- [ ] Deployment guides, end-to-end tests and contributor documentation.

## Free-tier policy

Core technical checks must not require an AI API key. Optional AI and browser providers are disabled by default, carry explicit quota limits, and must never silently fall back to a paid service. Free-tier limits can change; verify current provider terms before deployment.
