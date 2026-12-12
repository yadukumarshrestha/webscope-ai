import { describe, expect, it } from "vitest";
import { analyzeHtmlSnapshot, normalizePublicSiteUrl } from "./index";

describe("analyzeHtmlSnapshot", () => {
  it("reports missing title, description, H1, language, viewport and canonical", () => {
    const findings = analyzeHtmlSnapshot({ html: "<html><head></head><body><p>Hello</p></body></html>", pageUrl: "https://example.com/" });
    const ids = findings.map((finding) => finding.ruleId);
    expect(ids).toEqual(expect.arrayContaining([
      "META_TITLE_MISSING", "META_DESCRIPTION_MISSING", "HEADING_H1_MISSING",
      "HTML_LANG_MISSING", "MOBILE_VIEWPORT_MISSING", "CANONICAL_MISSING"
    ]));
  });

  it("detects duplicate titles and descriptions and missing image alt", () => {
    const html = `<html lang="en"><head><title>One</title><title>Two</title>
      <meta name="description" content="First"><meta name="description" content="Second">
      <meta name="viewport" content="width=device-width, initial-scale=1">
      <link rel="canonical" href="https://example.com/"></head>
      <body><h1>Heading</h1><img src="/cover.jpg"></body></html>`;
    const ids = analyzeHtmlSnapshot({ html, pageUrl: "https://example.com/" }).map((finding) => finding.ruleId);
    expect(ids).toContain("META_TITLE_DUPLICATE");
    expect(ids).toContain("META_DESCRIPTION_DUPLICATE");
    expect(ids).toContain("IMAGE_ALT_MISSING");
  });

  it("rejects oversized HTML snapshots", () => {
    expect(() => analyzeHtmlSnapshot({ html: "x".repeat(512 * 1024 + 1), pageUrl: "https://example.com/" })).toThrow(/512 KiB/);
  });
});

describe("normalizePublicSiteUrl", () => {
  it("normalizes a public HTTPS hostname", () => {
    expect(normalizePublicSiteUrl("https://Example.com/blog?q=1#top")).toBe("https://example.com");
  });
  it("rejects local and IP-literal targets", () => {
    expect(() => normalizePublicSiteUrl("http://localhost:8080")).toThrow();
    expect(() => normalizePublicSiteUrl("http://127.0.0.1")).toThrow();
    expect(() => normalizePublicSiteUrl("http://router.local")).toThrow();
    expect(() => normalizePublicSiteUrl("http://intranet")).toThrow();
    expect(() => normalizePublicSiteUrl("http://site.example")).toThrow();
    expect(() => normalizePublicSiteUrl("http://hidden.onion")).toThrow();
  });
  it("rejects non-HTTP protocols and credentials", () => {
    expect(() => normalizePublicSiteUrl("file:///etc/passwd")).toThrow();
    expect(() => normalizePublicSiteUrl("https://user:pass@example.com")).toThrow();
  });
});
