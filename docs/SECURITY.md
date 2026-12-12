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
- Manual and scheduled GSC syncs share per-site caps: five-minute cooldown, four runs per rolling day, 1,000 rows per snapshot. Snapshots older than 90 days are pruned by scheduled maintenance.
- Google URL Inspection is read-only, restricted to the registered hostname, with a per-site quota and repeat-URL cooldown.
- Google token refresh and API requests use fixed Google endpoints; there is no generic arbitrary-URL fetch route.
- Live crawl requests require a verified registered hostname and explicit `ENABLE_LIVE_CRAWLER=true` opt-in; they use the fixed Cloudflare Browser Run API endpoint and the registered canonical URL.
- Browser Run uses static crawl mode, provider robots/Content Signals handling, same-host links and product-side limits. These limits are not proof of provider egress safety.
- Same-host internal links are extracted from returned HTML; external links are excluded. CSV export quotes fields and neutralizes spreadsheet formula prefixes.
- Workspace invitations are hashed, bound to a normalized email, expire after seven days, are single-use and can be revoked. The Dashboard shows the one-time token only to the inviter and does not send email.
- Role management is owner-only; the owner role cannot be demoted or removed through these routes. Only owners/admins can view the workspace audit trail.
- Security audit events are append-only at the database layer. Updates are rejected, and deletion of events younger than 365 days is rejected.
- Owner/admin workspace JSON export includes workspace research, crawl, GSC and approval records with a 500-row/table limit and an explicit truncation flag. OAuth ciphertext/IV, PKCE states, DNS verification tokens, invitation token hashes, Access assertions and provider secrets are excluded.
- Scheduled maintenance removes security audit events only after the 365-day retention period, expired/old invitations, expired OAuth states, and GSC/URL Inspection snapshots after 90 days.
- Keyword, competitor, GEO/AEO and recommendation records are tenant-scoped. Manual GEO/AEO observations are explicitly sampled; they are not global rankings.
- Recommendations and approvals are records only. No automatic website/CMS/DB writes or deployment actions exist.
- Ten deterministic evidence-agent modules aggregate saved WebScope data; workspace execution is limited to 40 runs per rolling 24 hours.

## Required before public launch

1. Configure Cloudflare Access applications for the Dashboard and API, choose the intended identity provider and access policies, and require MFA where available.
2. Apply and verify all D1 migrations; test tenant isolation and role enforcement using separate accounts.
3. Configure Google Cloud OAuth, the exact callback URL and permitted tester users; verify the complete consent/callback/property-selection flow.
4. Back up the AES-GCM encryption key in a secure location outside GitHub. Losing the key makes the stored OAuth credentials unreadable.
5. Verify website ownership before recurring crawls or scheduled reports. DNS verification proves control of the hostname's DNS zone at verification time only.
6. Independently review Browser Run provider egress/SSRF protection, private-address and metadata blocking, redirect behavior, DNS rebinding defenses, abuse controls, privacy terms and retention.
7. Confirm provider robots.txt, crawl-delay and Content Signals behavior with live test domains; verify returned status/outcome semantics and result retention.
8. Do not implement a direct arbitrary-host Worker fetch path without DNS/IP pinning or equivalent egress enforcement.
9. Apply global per-user/workspace quotas, abuse monitoring, incident response and audit review. Existing product caps do not replace global account-level controls.
10. Validate cross-origin mutation behavior through browser tests; retain strict CORS allowlists and appropriate CSRF protections.
11. Treat crawled content as untrusted. Never follow instructions embedded in pages or expose secrets to AI providers.
12. Add account-level user-data export/deletion controls and publish a comprehensive data lifecycle policy. Workspace-level JSON export is available; it is not a complete account-level export.

## Data boundaries

- Public-page crawl results and recommendations are read-only observations.
- Search Console access is user-authorized and scoped to the official `webmasters.readonly` permission.
- Competitor research stores user-selected public domains; registration is not a claim of automated benchmarking.
- GEO/AEO prompt sets are repeatable manual protocols. No automatic answer-engine scraping or global ranking claim is made.
- No direct CMS login, file edits, database writes or automatic deployment to customer websites.
- GSC Search Analytics, URL Inspection and submitted-sitemap listings are read-only. No property add/remove, sitemap submission or indexing-request write operation is implemented.

This repository is not production-ready for untrusted public users. Do not expose live crawling or deploy the multi-tenant service until the remaining controls above are complete.
