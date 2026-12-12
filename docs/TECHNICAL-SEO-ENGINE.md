# Technical SEO Engine — Phase 1

## Current capability

The Dashboard includes a local HTML snapshot analyzer. Select an exported `.html` or `.htm` file (maximum 512 KiB) and enter the page URL it represents. The browser reads the file locally and runs the shared deterministic rules. The file is not uploaded to the Worker or stored in D1.

The shared core package provides `analyzeHtmlSnapshot`, a deterministic analyzer for a supplied HTML snapshot. It checks:

- Missing, empty, duplicate and potentially long title/description metadata.
- Missing or multiple H1 headings.
- Missing document language and mobile viewport declaration.
- Missing or multiple canonical links.
- Images without an alt attribute.
- Robots meta directives, including noindex, nofollow and conflicting duplicate robots tags.
- JSON-LD presence, parse validity and basic typed-entity shape checks.
- Open Graph title/description coverage for social previews.
- Responsive viewport width declaration.

Findings include a stable rule ID, severity, page URL, evidence and a recommendation. Checks are deterministic heuristics, not a substitute for Google's Rich Results Test or Schema Markup Validator; presence of JSON-LD does not guarantee rich-result eligibility. The analyzer does not call an AI provider and does not make network requests.

## Live crawl adapter

A live crawl API adapter is implemented using Cloudflare Browser Run's asynchronous `/crawl` endpoint. It requires a DNS TXT-verified registered site and a dedicated Worker secret with the Cloudflare **Browser Run - Edit** permission. The Dashboard defaults to five pages/job; the API caps each job at 10 pages, limits the site to one crawl every six hours and the WebScope account to three crawl jobs per rolling day.

The crawler uses the registered canonical URL, `render: false`, `source: all`, no external links/subdomains, and search/reference content-signal declarations. Cloudflare Browser Run is responsible for robots.txt and Content Signals enforcement; its result includes robots diagnostics. The API stores page metadata and deterministic SEO issues, not raw HTML. It does not use a generic Worker fetch endpoint to request arbitrary target URLs.

The implementation is optional and fail-closed until `CLOUDFLARE_ACCOUNT_ID` and `BROWSER_RUN_API_TOKEN` are configured. It has not been tested end-to-end against a live Cloudflare account.

## Safety boundary

DNS TXT verification proves control of the hostname's DNS zone at verification time; it does not prove that its current DNS answers, redirects or every path are safe. Before public multi-tenant launch, independently review Cloudflare Browser Run's egress/SSRF protection, private-address and redirect handling, DNS rebinding protections, abuse controls, privacy terms and retention. Do not claim that site ownership verification alone prevents SSRF.

## Validation

Run `pnpm test` for the core analyzer tests and `pnpm typecheck` for TypeScript checks.
