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
- [x] Optional Cloudflare Browser Run crawl adapter for DNS TXT-verified sites (static mode, no external links/subdomains).
- [x] robots.txt/content-signal-aware crawl job and sitemap/link discovery through the Browser Run provider.
- [x] Per-origin robots diagnostics, page metadata capture, persisted issues and crawl history.
- [x] Product crawl limits: 10 pages/job, three jobs per rolling day account-wide, one crawl per site per six hours.
- [ ] Live end-to-end test against a configured Cloudflare account and independent review of Browser Run egress/SSRF/redirect safeguards.
- [ ] Internal link graph, performance metrics, structured-data validation against external validators and report export.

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
- [x] Daily scheduled query snapshot Cron Trigger (01:00 UTC, up to 15 sites/trigger; shares site quota).
- [ ] Trend visualizations and historical comparison across saved snapshots.
- [x] Google URL Inspection read-only API with indexed-version result history and a 20-inspection/site/day WebScope cap.
- [ ] Sitemap visibility listing and broader index coverage dashboards.

## Phase 4 — Research
- [x] Manual keyword library per site with source, language and heuristic search intent.
- [x] Public competitor hostname registry per site.
- [ ] Keyword discovery/volume/difficulty provider with source and quota attribution.
- [ ] Automated public competitor crawling, comparison and content gap analysis.

## Phase 5 — GEO / AEO / content
- [x] Record manual prompt/platform observations with observed, not observed and not tested states.
- [x] Preserve optional answer excerpts, citation domains and HTTPS evidence URL.
- [ ] Reproducible prompt-set sampling across language, locale, account state and observation date.
- [ ] Structured content, entity and answer-readiness scoring from verifiable page evidence.

## Phase 6 — Agents and automation
- [x] Ten deterministic evidence aggregation task modules: GSC, technical SEO, keyword, competitor, GEO, AEO, content, indexing, browser research and strategy.
- [x] Persist agent runs, evidence references, run status and a workspace daily run cap.
- [x] Approval center with draft, submit, approve and reject transitions and event history.
- [ ] Durable async queue, cancellation, retries and schedule triggers for agent tasks.
- [ ] Optional LLM/model router with hard provider budgets, never required for core audits.
- [ ] Notifications, Telegram integration, review queue and exportable patches.

## Phase 7 — Production readiness
- [ ] Tenant isolation, security review, abuse protection and retention controls.
- [ ] Per-user/workspace/site rate limits, quotas and audit logs.
- [ ] Usage dashboard and hard provider quotas.
- [ ] Deployment guides, end-to-end tests and contributor documentation.

## Free-tier policy

Core technical checks must not require an AI API key. Optional AI and browser providers are disabled by default, carry explicit quota limits, and must never silently fall back to a paid service. Free-tier limits can change; verify current provider terms before deployment.
