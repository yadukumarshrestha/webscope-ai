# Security baseline

WebScope AI inspects public websites without modifying them. A read-only product still makes outbound requests and handles integration credentials, so production requires strict controls.

## Required before public launch

1. Add authentication and enforce workspace membership and role checks on every API route.
2. Verify site ownership before recurring crawls or Search Console connections.
3. Prevent SSRF: resolve DNS, reject loopback/private/link-local/reserved IPv4 and IPv6 addresses, re-check every redirect and DNS resolution, and block cloud metadata endpoints.
4. Restrict crawler protocols to HTTP(S), ports to 80/443, response size, redirects, concurrency and request rate. Respect robots.txt and crawl-delay where applicable.
5. Isolate crawler egress from dashboard/API requests.
6. Encrypt OAuth refresh tokens and provider secrets. Never log credentials.
7. Apply per-user, per-workspace and per-site quotas, abuse detection and audit logs.
8. Use strict CORS allowlists, CSRF protection for cookie sessions, secure/HttpOnly/SameSite cookies and rate limits.
9. Treat crawled content as untrusted. Never follow instructions embedded in pages or expose secrets to AI providers.
10. Provide deletion/export controls and a retention policy.

## Data boundaries

- Public-page crawl results and recommendations are read-only observations.
- Search Console access is user-authorized and scoped to selected properties.
- Competitor research uses public information only.
- No direct CMS login, file edits, database writes or automatic deployment to customer websites.

This repository is not production-ready for untrusted public users. Do not expose unauthenticated site-registration or crawl endpoints.
