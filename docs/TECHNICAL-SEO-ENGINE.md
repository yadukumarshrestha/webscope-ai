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

## Safety boundary

This is not yet a live-site crawler. The input HTML must be obtained through a separately secured ingestion path. Do not expose an unauthenticated endpoint that fetches arbitrary URLs.

The URL normalization helper is syntax-level validation only. Before any future outbound fetch, the crawler must enforce DNS resolution and public-IP checks, block IPv4/IPv6 private, loopback, link-local, multicast, reserved and metadata ranges, revalidate every redirect, defend against DNS rebinding, cap response bytes/time/redirects, and apply network egress restrictions. A hostname passing normalization is not proof that it resolves to a public address.

## Validation

Run `pnpm test` for the core analyzer tests and `pnpm typecheck` for TypeScript checks.
