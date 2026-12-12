# Roadmap

## Phase 1 — Foundation and workspace governance
- [x] Monorepo: Next.js dashboard, Cloudflare Worker API and shared core.
- [x] Multi-workspace D1 schema, tenant membership checks and role-aware access.
- [x] Cloudflare Access JWT authentication middleware (account configuration remains required).
- [x] Workspace and site registration dashboard.
- [x] DNS TXT ownership challenge and verification endpoint with per-site retry limit.
- [x] Email-bound, seven-day, one-time workspace invitations; accept/revoke and role management.
- [x] Append-only workspace security audit events with a 365-day minimum retention guard.
- [x] Owner/admin workspace JSON export with secrets redacted and bounded row limits.
- [ ] Account-level export/deletion, invitation email delivery and external security assessment.

## Phase 2 — Technical SEO
- [x] Deterministic HTML analyzer: title, description, H1, language, viewport, canonical, image alt, robots, JSON-LD and Open Graph.
- [x] Browser-only local HTML audit and answer-readiness/entity evidence assessment.
- [x] Optional Cloudflare Browser Run adapter for DNS TXT-verified sites; disabled until provider config is supplied.
- [x] robots.txt/sitemap discovery, same-host page analysis, internal link extraction and persisted crawl findings.
- [x] Internal link graph API and spreadsheet-safe CSV export for completed crawl reports.
- [x] Crawl limits: 10 pages/job, three jobs per rolling day and one job per site per six hours.
- [ ] Independent Browser Run egress/SSRF/redirect review and live-account end-to-end validation.
- [ ] Performance/Core Web Vitals metrics, deeper link status checks and external structured-data validation.

## Phase 3 — Google Search Console and indexing
- [x] Read-only Google OAuth code flow with state + PKCE and AES-GCM token storage.
- [x] Property discovery and registered-hostname matching before selecting a property.
- [x] Search Analytics snapshots, saved rows/history, five-minute cooldown, four runs/site/day and 1,000 rows/snapshot.
- [x] Daily read-only GSC query snapshot Cron Trigger at 01:00 UTC; up to 15 sites per scheduled run.
- [x] Trend aggregation and Dashboard visualization across saved query snapshots.
- [x] Import saved GSC queries into the Keyword Lab with clicks, impressions, CTR and average-position evidence.
- [x] Read-only Google URL Inspection and submitted-sitemap listing/history.
- [ ] Production Google OAuth consent and live account verification.
- [ ] Broader query/page/country/device trend comparisons and coverage alerts.

## Phase 4 — Keyword and competitor research
- [x] Manual keyword library with language, source and heuristic intent label.
- [x] GSC query import with snapshot-linked metrics and source attribution.
- [x] User-selected public competitor-domain registry.
- [ ] Keyword volume/difficulty provider with verified source, plan and quota.
- [ ] Automated public competitor comparison, content-gap analysis and backlink research.

## Phase 5 — GEO / AEO / content intelligence
- [x] Manual GEO/AEO observations with observed, not observed and not tested states.
- [x] Repeatable English, Nepali and Hindi prompt sets with linked observation records.
- [x] Local HTML answer-readiness signals for title, summary, heading, structured entities, author/date and entity references.
- [ ] Controlled multi-region prompt sampling, repeat-session evidence and lawful source capture.
- [ ] More complete content/entity reconciliation and independently validated schema checks.

## Phase 6 — Evidence agents and approvals
- [x] Ten deterministic evidence modules: GSC, technical SEO, keyword, competitor, GEO, AEO, content, indexing, browser research and strategy.
- [x] Persisted agent runs, evidence records and atomic workspace daily run cap.
- [x] Approval workflow: draft, submit, approve and reject, without applying website changes.
- [ ] Durable asynchronous queue, retries, cancellation and scheduled research runs.
- [ ] Optional LLM/model router with hard spend budgets; AI must not be required for core checks.
- [ ] Notifications, Telegram and exportable/manual patch packages.

## Phase 7 — Production readiness and deployment
- [x] CI applies all local D1 migrations, runs tests, typechecks workspaces, builds Dashboard and verifies static export.
- [x] Scheduled cleanup for expired OAuth states, invitations and retained GSC/inspection data.
- [ ] Configure real Cloudflare Access, D1, Pages custom domain, Worker custom domain and secrets.
- [ ] Verify tenant isolation, invitation flows, role enforcement and GSC OAuth with separate real accounts.
- [ ] Independent crawler SSRF/egress review before live crawl enablement.
- [ ] User-level data export/deletion, broader abuse monitoring and production incident procedures.
- [ ] Production security review and operational dashboards.

## Free-tier policy

Core technical checks must not require an AI API key. Optional AI and browser providers are disabled by default, have explicit quotas and must never silently fall back to a paid service. Free-tier limits and provider terms can change; verify them before deployment.
