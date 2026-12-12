# Roadmap

## Phase 1 — Foundation
- [x] Monorepo: Next.js dashboard, Cloudflare Worker API, shared core package.
- [x] Initial D1 multi-workspace/site schema.
- [x] Read-only product boundary and security baseline.
- [ ] Authentication, workspace creation and membership enforcement.
- [ ] Site registration and ownership verification.

## Phase 2 — Technical SEO
- [ ] Safe crawler with DNS/IP validation at request time and redirect re-validation.
- [ ] robots.txt and sitemap discovery.
- [ ] Title, description, canonical, heading, status-code, image-alt, internal-link and structured-data checks.
- [ ] Crawl limits, scheduling, persisted findings and report export.

## Phase 3 — Search Console
- [ ] Google OAuth and property picker.
- [ ] Search Analytics queries and trend visualizations.
- [ ] Token encryption, revocation and sync quotas.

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
- [ ] Usage dashboard and hard provider quotas.
- [ ] Deployment guides, tests and contributor documentation.

## Free-tier policy

Core technical checks must not require an AI API key. Optional AI and browser providers are disabled by default, carry explicit quota limits, and must never silently fall back to a paid service. Free-tier limits can change; verify current provider terms before deployment.
