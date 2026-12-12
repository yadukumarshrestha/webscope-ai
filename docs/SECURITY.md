# Security baseline

WebScope AI inspects public websites without modifying them. A read-only product still makes outbound requests and handles integration credentials, so production requires strict controls.

## Implemented foundation

- Protected workspace API routes verify the Cloudflare Access JWT signature, issuer and audience using the team's JWKS endpoint.
- Verified subject/email claims are synchronized into the D1 users table.
- Workspace and site reads are scoped to a verified workspace membership.
- Site registration and integration changes require owner/admin/analyst membership; viewer role is read-only.
- Site ownership can be verified using a random DNS TXT challenge, checked through a fixed Cloudflare DNS-over-HTTPS endpoint with a per-site one-minute retry limit.
- JSON request bodies are capped at 16 KiB.
- CORS is restricted to the configured dashboard origin (or localhost development origins outside production).
- Google OAuth uses a one-time hashed state, a PKCE S256 verifier and the read-only `webmasters.readonly` scope.
- Google access/refresh credentials and the PKCE verifier are encrypted with AES-GCM before storage in D1.
- Google Search Console properties are matched to the registered website before selection; unrelated domains are rejected.
- Manual GSC syncs are capped to one per five minutes, four per site per rolling day and 1,000 rows per snapshot. GSC snapshots older than 90 days are pruned on the next sync.
- Google URL Inspection is read-only, restricts URLs to the registered site hostname, caps requests at 20 per site per rolling day and applies a five-minute same-URL cooldown.
- Google token refresh and API requests use fixed Google endpoints; there is no generic arbitrary-URL fetch route.
- Live crawl requests require a verified registered hostname and an explicit `ENABLE_LIVE_CRAWLER=true` opt-in; they use a fixed Cloudflare Browser Run API endpoint, the customer's saved canonical URL and no external links/subdomains.
- Browser Run audits use provider robots/Content Signals handling, static fetch mode, at most 10 pages/job, three jobs per WebScope account per rolling day and one job per site per six hours. These limits are product-side caps, not proof of provider egress safety.
- Keyword, competitor, GEO/AEO and recommendation records are tenant-scoped to a workspace and registered site. Manual GEO/AEO observations are explicitly sampled; they are not global rankings.
- Recommendations and approvals are records only. No automatic website/CMS/DB writes or deployment actions exist.
- Evidence-agent jobs aggregate saved records without paid model calls; their daily workspace cap is 40.

## Required before public launch

1. Configure Cloudflare Access applications for the dashboard and API, choose the intended identity provider and access policies, and require MFA where available.
2. Apply and verify all D1 migrations; test tenant isolation and role enforcement using separate accounts.
3. Configure Google Cloud OAuth, the exact callback URL and permitted tester users; verify the complete consent/callback/property-selection flow.
4. Back up the AES-GCM encryption key in a secure location outside GitHub. Losing the key makes the stored OAuth credentials unreadable.
5. Verify website ownership before recurring crawls or scheduled reports. The current DNS check is proof of hostname control only.
6. Independently review the Browser Run provider's egress/SSRF controls, DNS resolution behavior, private-address/metadata blocking, redirect handling and abuse defenses. A DNS TXT ownership proof does not prove that the current DNS answers or redirects are safe.
7. Confirm provider robots.txt, crawl-delay and Content Signals behavior with live test domains; check result status/outcome semantics and data retention.
8. Restrict crawl protocols/ports, response size, redirects, concurrency and request rate where provider controls permit. Keep external links and subdomains disabled by default.
9. Do not implement a direct arbitrary-host Worker fetch path without DNS/IP pinning or equivalent egress enforcement.
9. Apply per-user, per-workspace and per-site quotas, abuse detection and audit logs.
10. Validate cross-origin mutation behavior through browser tests; retain strict CORS allowlists and appropriate CSRF protections.
11. Treat crawled content as untrusted. Never follow instructions embedded in pages or expose secrets to AI providers.
12. Provide account-level export/deletion controls and a broader workspace-data retention policy. GSC snapshot retention is currently 90 days.

## Data boundaries

- Public-page crawl results and recommendations are read-only observations.
- Search Console access is user-authorized and scoped to the official `webmasters.readonly` permission.
- Competitor research uses public information only.
- No direct CMS login, file edits, database writes or automatic deployment to customer websites.
- The current GSC API supports read-only property listing, Search Analytics and indexed-version URL Inspection. No property add/remove, sitemap submission or indexing-request write operations are implemented.

This repository is not production-ready for untrusted public users. Do not expose live crawling or deploy the multi-tenant service until the remaining controls above are complete.
