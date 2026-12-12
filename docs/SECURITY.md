# Security baseline

WebScope AI inspects public websites without modifying them. A read-only product still makes outbound requests and handles integration credentials, so production requires strict controls.

## Implemented foundation

- Protected workspace API routes verify the Cloudflare Access JWT signature, issuer and audience using the team's JWKS endpoint.
- Verified subject/email claims are synchronized into the D1 users table.
- Workspace and site reads are scoped to a verified workspace membership.
- Site registration requires owner/admin/analyst membership; viewer role is read-only.
- JSON request bodies are capped at 16 KiB.
- CORS is restricted to the configured dashboard origin (or localhost development origins outside production).
- Workspace routes return no-store responses after authentication.

## Required before public launch

1. Configure Cloudflare Access applications for both dashboard and API, choose the intended identity provider and access policies, and require MFA where available.
2. Apply and verify D1 migrations; test tenant isolation and role enforcement using separate accounts.
3. Verify site ownership before recurring crawls or Search Console connections.
4. Prevent SSRF: resolve DNS, reject loopback/private/link-local/reserved IPv4 and IPv6 addresses, re-check every redirect and DNS resolution, and block cloud metadata endpoints.
5. Restrict crawler protocols to HTTP(S), ports to 80/443, response size, redirects, concurrency and request rate. Respect robots.txt and crawl-delay where applicable.
6. Isolate crawler egress from dashboard/API requests.
7. Encrypt OAuth refresh tokens and provider secrets. Never log credentials.
8. Apply per-user, per-workspace and per-site quotas, abuse detection and audit logs.
9. Validate cross-origin mutation behavior through browser tests; retain strict CORS allowlists and CSRF protections.
10. Treat crawled content as untrusted. Never follow instructions embedded in pages or expose secrets to AI providers.
11. Provide deletion/export controls and a retention policy.

## Data boundaries

- Public-page crawl results and recommendations are read-only observations.
- Search Console access is user-authorized and scoped to selected properties.
- Competitor research uses public information only.
- No direct CMS login, file edits, database writes or automatic deployment to customer websites.

This repository is not production-ready for untrusted public users. Do not expose live crawling or deploy the multi-tenant service until the remaining controls above are complete.
