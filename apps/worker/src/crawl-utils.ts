export type RobotsSummary = {
  sitemaps: string[];
  crawlDelaySeconds: number | null;
  userAgentGroups: Array<{ userAgents: string[]; allow: string[]; disallow: string[] }>;
};

export function parseRobotsTxt(source: string, origin: string): RobotsSummary {
  const sitemaps = new Set<string>();
  const groups: RobotsSummary["userAgentGroups"] = [];
  let current: RobotsSummary["userAgentGroups"][number] | null = null;
  let sawRule = false;
  let crawlDelaySeconds: number | null = null;

  for (const rawLine of source.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, "").trim();
    if (!line) continue;
    const separator = line.indexOf(":");
    if (separator < 0) continue;
    const key = line.slice(0, separator).trim().toLowerCase();
    const value = line.slice(separator + 1).trim();
    if (!value) continue;
    if (key === "sitemap") {
      try {
        const sitemap = new URL(value, origin);
        if (["http:", "https:"].includes(sitemap.protocol) && !sitemap.username && !sitemap.password) sitemaps.add(sitemap.toString());
      } catch { /* malformed sitemap */ }
      continue;
    }
    if (key === "user-agent") {
      if (!current || sawRule) {
        current = { userAgents: [], allow: [], disallow: [] };
        groups.push(current);
        sawRule = false;
      }
      current.userAgents.push(value.toLowerCase());
      continue;
    }
    if (!current) continue;
    if (key === "allow") current.allow.push(value);
    if (key === "disallow") current.disallow.push(value);
    if (key === "crawl-delay") {
      const seconds = Number(value);
      if (Number.isFinite(seconds) && seconds >= 0 && seconds <= 60) crawlDelaySeconds = Math.max(crawlDelaySeconds ?? 0, seconds);
    }
    if (["allow", "disallow", "crawl-delay"].includes(key)) sawRule = true;
  }
  return { sitemaps: [...sitemaps].slice(0, 50), crawlDelaySeconds, userAgentGroups: groups };
}

function decodeXmlText(value: string): string {
  return value.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'");
}

export function parseSitemapLocations(xml: string, baseUrl: string, maxEntries = 5000): string[] {
  if (xml.length > 5 * 1024 * 1024) throw new Error("Sitemap XML exceeds the 5 MiB parser limit.");
  const base = new URL(baseUrl);
  const unique = new Set<string>();
  for (const match of xml.matchAll(/<loc\b[^>]*>([\s\S]*?)<\/loc\s*>/gi)) {
    const raw = decodeXmlText(match[1].trim());
    if (!raw) continue;
    try {
      const url = new URL(raw, base);
      if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) continue;
      if (url.hostname.toLowerCase() !== base.hostname.toLowerCase()) continue;
      url.hash = "";
      unique.add(url.toString());
      if (unique.size >= maxEntries) break;
    } catch { /* malformed URL */ }
  }
  return [...unique];
}

export type HtmlPageSignals = {
  title: string | null;
  description: string | null;
  canonicalUrl: string | null;
  robots: string | null;
  language: string | null;
  h1Count: number;
  wordCount: number;
  hasJsonLd: boolean;
};

function attribute(tag: string, name: string): string | null {
  const pattern = new RegExp("\\b" + name + "\\s*=\\s*(?:\"([^\"]*)\"|'([^']*)'|([^\\s>]+))", "i");
  const match = tag.match(pattern);
  return match?.[1] ?? match?.[2] ?? match?.[3] ?? null;
}

export function extractHtmlPageSignals(html: string): HtmlPageSignals {
  const title = html.match(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/i)?.[1]?.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim() ?? null;
  const metas = [...html.matchAll(/<meta\b[^>]*>/gi)].map(([tag]) => tag);
  const descriptionTag = metas.find((tag) => (attribute(tag, "name") ?? "").toLowerCase() === "description");
  const description = descriptionTag ? attribute(descriptionTag, "content") : null;
  const robots = metas.filter((tag) => (attribute(tag, "name") ?? "").toLowerCase() === "robots")
    .map((tag) => attribute(tag, "content") ?? "").filter(Boolean).join(", ") || null;
  const canonicalTag = [...html.matchAll(/<link\b[^>]*>/gi)].map(([tag]) => tag)
    .find((tag) => (attribute(tag, "rel") ?? "").toLowerCase().split(/\s+/).includes("canonical"));
  const canonicalUrl = canonicalTag ? attribute(canonicalTag, "href") : null;
  const htmlTag = html.match(/<html\b[^>]*>/i)?.[0] ?? "";
  const language = htmlTag ? attribute(htmlTag, "lang") : null;
  const h1Count = [...html.matchAll(/<h1\b[^>]*>/gi)].length;
  const plainText = html.replace(/<(script|style|noscript)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ")
    .replace(/<[^>]+>/g, " ").replace(/&nbsp;/gi, " ").replace(/&amp;/gi, "&").replace(/\s+/g, " ").trim();
  const wordCount = plainText ? plainText.split(" ").filter(Boolean).length : 0;
  const hasJsonLd = /<script\b[^>]*type\s*=\s*(?:"application\/ld\+json"|'application\/ld\+json')/i.test(html);
  return { title, description, canonicalUrl, robots, language, h1Count, wordCount, hasJsonLd };
}

export function isSameHostnamePage(siteHostname: string, candidateUrl: string): boolean {
  try {
    const url = new URL(candidateUrl);
    return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password &&
      (!url.port || ["80", "443"].includes(url.port)) &&
      url.hostname.toLowerCase().replace(/\.$/, "") === siteHostname.toLowerCase().replace(/\.$/, "");
  } catch {
    return false;
  }
}

export type InternalLink = {
  targetUrl: string;
  anchorText: string | null;
  nofollow: boolean;
};

export function extractInternalLinks(html: string, sourceUrl: string, siteHostname: string, maxLinks = 200): InternalLink[] {
  if (html.length > 512 * 1024) return [];
  let source: URL;
  try { source = new URL(sourceUrl); } catch { return []; }
  if (!isSameHostnamePage(siteHostname, source.toString())) return [];
  const links = new Map<string, InternalLink>();
  for (const match of html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi)) {
    const tag = "<a " + match[1] + ">";
    const rawHref = attribute(tag, "href");
    if (!rawHref) continue;
    try {
      const url = new URL(decodeXmlText(rawHref.trim()), source);
      if (!isSameHostnamePage(siteHostname, url.toString())) continue;
      url.hash = "";
      const targetUrl = url.toString();
      if (targetUrl === source.toString() || links.has(targetUrl)) continue;
      const anchorText = decodeXmlText(match[2].replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim()).slice(0, 200) || null;
      const rel = (attribute(tag, "rel") ?? "").toLowerCase().split(/\s+/);
      links.set(targetUrl, { targetUrl, anchorText, nofollow: rel.includes("nofollow") });
      if (links.size >= Math.max(1, Math.min(500, maxLinks))) break;
    } catch { /* malformed or unsupported href */ }
  }
  return [...links.values()];
}
