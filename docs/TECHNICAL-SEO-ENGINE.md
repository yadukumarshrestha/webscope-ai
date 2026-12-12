# Technical SEO Engine

## Local HTML snapshot analysis

The Dashboard includes a local HTML snapshot analyzer. Select an exported `.html` or `.htm` file (maximum 512 KiB) and enter the page URL it represents. The browser reads the file locally and runs the shared deterministic rules. The file is not uploaded to the Worker or stored in D1.

The shared core package provides `analyzeHtmlSnapshot`. It checks:

- Missing, empty, duplicate and potentially long title/description metadata.
- Missing or multiple H1 headings.
- Missing document language and mobile viewport declarations.
- Missing or multiple canonical links.
- Images without an alt attribute.
- Robots meta directives, including noindex, nofollow and conflicting duplicate robots tags.
- JSON-LD presence, parse validity and basic typed-entity shape checks.
- Open Graph title/description coverage for social previews.
- Responsive viewport width declaration.

The core package also provides `analyzeAnswerReadiness`, an evidence-only snapshot assessment of title, description, heading, JSON-LD types, named entities, article authorship/date, organization/person entities, Q&A schema types and HTTPS `sameAs` references. Its measurement label is `page_snapshot_evidence_only`: it is not an answer-engine ranking, citation prediction or rich-result eligibility test.

## Live crawl adapter

An optional live crawl API adapter uses Cloudflare Browser Run's asynchronous `/crawl` endpoint. It requires a DNS TXT-verified registered site and a dedicated Worker secret with the Cloudflare **Browser Run - Edit** permission. The Dashboard defaults to five pages/job; the API caps each job at 10 pages, limits the site to one crawl every six hours and the WebScope account to three crawl jobs per rolling day.

The crawler uses the registered canonical URL, `render: false`, same-host links only, and provider-side robots/Content Signals handling. Cloudflare Browser Run is responsible for robots.txt and Content Signals enforcement; returned results include robots diagnostics. The API stores page metadata, internal links and deterministic SEO issues, not raw HTML.

The crawl result exposes:

- Page-level title/description/canonical/word count/H1/robots/JSON-LD signals.
- Deterministic issues from the shared HTML analyzer.
- Same-host internal-link graph records with anchor text and `nofollow` state.
- CSV export combining page rows and issue rows. CSV cells are quoted and formula-prefixed data is neutralized for spreadsheet safety.

Internal-link counts cover the HTML returned by the crawl only. They are not a full-site graph when the crawler reaches the page limit or a page's links are not present in static HTML.

## Safety boundary

Live crawling is optional and fail-closed until `CLOUDFLARE_ACCOUNT_ID` and `BROWSER_RUN_API_TOKEN` are configured and `ENABLE_LIVE_CRAWLER=true` is explicitly set. DNS TXT verification proves control of the hostname's DNS zone at verification time; it does not prove that current DNS answers, redirects or every path are safe.

Before public multi-tenant launch, independently review Browser Run provider egress/SSRF protection, private-address and metadata blocking, redirect handling, DNS rebinding protections, abuse controls, privacy terms and retention. Do not claim that ownership verification alone prevents SSRF. Do not implement a direct arbitrary-host Worker fetch path without DNS/IP pinning or equivalent egress enforcement.

## Validation

Run `pnpm test` for the core and crawler parser tests and `pnpm typecheck` for TypeScript checks.
