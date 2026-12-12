import { describe, expect, it } from "vitest";
import worker, { app } from "./index";
import { getSearchConsolePropertyHostname, isRelatedSearchConsoleProperty, isValidGscDate } from "./gsc-utils";

describe("Worker API security boundary", () => {
  it("keeps the health endpoint public and minimal", async () => {
    const response = await app.request("/api/health", { method: "GET" }, { APP_ENV: "test" });
    expect(response.status).toBe(200);
    const body = await response.json() as Record<string, unknown>;
    expect(body.ok).toBe(true);
    expect(body.service).toBe("webscope-ai-api");
    expect(body).not.toHaveProperty("database");
    expect(body).not.toHaveProperty("identity");
  });

  it("fails closed for protected routes when Cloudflare Access is not configured", async () => {
    const response = await app.request("/api/v1/me", { method: "GET" }, { APP_ENV: "test" });
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({
      error: "authentication_not_configured"
    });
  });

  it("does not accept an arbitrary Access team hostname", async () => {
    const response = await app.request(
      "/api/v1/workspaces",
      { method: "GET" },
      { APP_ENV: "test", CF_ACCESS_TEAM_DOMAIN: "attacker.example", CF_ACCESS_AUD: "aud" }
    );
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({
      error: "authentication_not_configured"
    });
  });

  it("rejects cross-origin workspace mutations before identity handling", async () => {
    const response = await app.request(
      "/api/v1/workspaces",
      { method: "POST", headers: { Origin: "https://attacker.example" } },
      {
        APP_ENV: "production",
        DASHBOARD_ORIGIN: "https://app.example.com",
        CF_ACCESS_TEAM_DOMAIN: "example-team.cloudflareaccess.com",
        CF_ACCESS_AUD: "test-audience"
      }
    );
    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({ error: "origin_not_allowed" });
  });

  it("keeps the production Worker scheduled handler wired", () => {
    expect(typeof worker.fetch).toBe("function");
    expect(typeof worker.scheduled).toBe("function");
  });

  it("protects the new crawl, indexing and research APIs behind Cloudflare Access", async () => {
    const paths = [
      "/api/v1/workspaces/workspace-1/sites/site-1/crawls",
      "/api/v1/workspaces/workspace-1/sites/site-1/url-inspections",
      "/api/v1/workspaces/workspace-1/sites/site-1/gsc/sitemaps",
      "/api/v1/workspaces/workspace-1/sites/site-1/keywords",
      "/api/v1/workspaces/workspace-1/sites/site-1/competitors",
      "/api/v1/workspaces/workspace-1/sites/site-1/visibility-observations",
      "/api/v1/workspaces/workspace-1/sites/site-1/recommendations",
      "/api/v1/workspaces/workspace-1/sites/site-1/agents"
    ];
    for (const path of paths) {
      const response = await app.request(path, { method: "GET" }, { APP_ENV: "test" });
      expect(response.status, path).toBe(503);
      await expect(response.json()).resolves.toMatchObject({ error: "authentication_not_configured" });
    }
  });

  it("rejects requests with no signed Access assertion", async () => {
    const response = await app.request(
      "/api/v1/workspaces",
      { method: "GET" },
      {
        APP_ENV: "production",
        DASHBOARD_ORIGIN: "https://app.example.com",
        CF_ACCESS_TEAM_DOMAIN: "example-team.cloudflareaccess.com",
        CF_ACCESS_AUD: "test-audience"
      }
    );
    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toMatchObject({ error: "unauthorized" });
  });
});


describe("Search Console property matching", () => {
  it("extracts hostnames from URL-prefix and domain properties", () => {
    expect(getSearchConsolePropertyHostname("https://www.example.com/")).toBe("www.example.com");
    expect(getSearchConsolePropertyHostname("sc-domain:example.com")).toBe("example.com");
  });

  it("accepts only the registered domain family", () => {
    expect(isRelatedSearchConsoleProperty("example.com", "sc-domain:example.com")).toBe(true);
    expect(isRelatedSearchConsoleProperty("www.example.com", "sc-domain:example.com")).toBe(true);
    expect(isRelatedSearchConsoleProperty("www.example.com", "https://www.example.com/")).toBe(true);
    expect(isRelatedSearchConsoleProperty("www.example.com", "https://example.com/")).toBe(false);
    expect(isRelatedSearchConsoleProperty("example.com", "https://blog.example.com/")).toBe(false);
    expect(isRelatedSearchConsoleProperty("example.com", "https://example.net/")).toBe(false);
    expect(isRelatedSearchConsoleProperty("example.com", "sc-domain:evil-example.com")).toBe(false);
  });

  it("rejects credentials, local hostnames and unrelated property forms", () => {
    expect(getSearchConsolePropertyHostname("https://user:pass@example.com/")).toBe(null);
    expect(getSearchConsolePropertyHostname("http://localhost/")).toBe(null);
    expect(getSearchConsolePropertyHostname("sc-creator-profile:example.com")).toBe(null);
  });
});


describe("Search Console date validation", () => {
  it("accepts real ISO calendar dates", () => {
    expect(isValidGscDate("2026-12-09")).toBe(true);
    expect(isValidGscDate("2024-02-29")).toBe(true);
  });

  it("rejects impossible dates and non-ISO formats", () => {
    expect(isValidGscDate("2026-02-29")).toBe(false);
    expect(isValidGscDate("2026-13-01")).toBe(false);
    expect(isValidGscDate("2026-2-01")).toBe(false);
    expect(isValidGscDate("12/09/2026")).toBe(false);
  });
});


import { extractHtmlPageSignals, extractInternalLinks, isSameHostnamePage, parseRobotsTxt, parseSitemapLocations } from "./crawl-utils";

describe("crawler discovery parsers", () => {
  it("parses sitemap declarations and crawl delay from robots.txt", () => {
    const parsed = parseRobotsTxt(
      "User-agent: *\nDisallow: /private/\nAllow: /private/public/\nCrawl-delay: 2\nSitemap: https://example.com/sitemap.xml",
      "https://example.com/"
    );
    expect(parsed.sitemaps).toEqual(["https://example.com/sitemap.xml"]);
    expect(parsed.crawlDelaySeconds).toBe(2);
    expect(parsed.userAgentGroups[0]?.disallow).toContain("/private/");
    expect(parsed.userAgentGroups[0]?.allow).toContain("/private/public/");
  });

  it("deduplicates sitemap locations and rejects external hosts", () => {
    const xml = "<urlset><url><loc>https://example.com/a</loc></url>" +
      "<url><loc>https://example.com/a</loc></url><url><loc>https://evil.example/a</loc></url></urlset>";
    expect(parseSitemapLocations(xml, "https://example.com/")).toEqual(["https://example.com/a"]);
  });

  it("extracts deterministic SEO page signals", () => {
    const html = "<html lang=\"ne\"><head><title>नमूना</title>" +
      "<meta name=\"description\" content=\"विवरण\"><meta name=\"robots\" content=\"index,follow\">" +
      "<link rel=\"canonical\" href=\"https://example.com/a\">" +
      "<script type=\"application/ld+json\">{\"@type\":\"Article\"}</script></head>" +
      "<body><h1>Heading</h1><p>One two three four</p></body></html>";
    expect(extractHtmlPageSignals(html)).toMatchObject({
      title: "नमूना", description: "विवरण", robots: "index,follow",
      canonicalUrl: "https://example.com/a", language: "ne", h1Count: 1, hasJsonLd: true
    });
  });

  it("extracts unique same-host internal links and nofollow metadata", () => {
    const html = `<html><body>
      <a href="/about#team">About our team</a>
      <a href="https://example.com/contact" rel="nofollow">Contact</a>
      <a href="https://evil.example/phish">External</a>
      <a href="http://127.0.0.1/private">Local</a>
      <a href="/about">Duplicate</a>
    </body></html>`;
    const links = extractInternalLinks(html, "https://example.com/", "example.com");
    expect(links).toHaveLength(2);
    expect(links[0]).toMatchObject({ targetUrl: "https://example.com/about", anchorText: "About our team", nofollow: false });
    expect(links[1]).toMatchObject({ targetUrl: "https://example.com/contact", nofollow: true });
  });

  it("accepts only pages on the registered host and standard web ports", () => {
    expect(isSameHostnamePage("example.com", "https://example.com/a")).toBe(true);
    expect(isSameHostnamePage("example.com", "https://www.example.com/a")).toBe(false);
    expect(isSameHostnamePage("example.com", "https://example.com:8443/a")).toBe(false);
    expect(isSameHostnamePage("example.com", "http://127.0.0.1/")).toBe(false);
  });
});
