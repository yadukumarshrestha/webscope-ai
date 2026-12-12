export type WorkspaceRole = "owner" | "admin" | "analyst" | "viewer";
export type AuditSeverity = "critical" | "high" | "medium" | "low" | "info";

export interface SiteInput {
  url: string;
  label?: string;
}

export interface AuditFinding {
  ruleId: string;
  severity: AuditSeverity;
  title: string;
  url: string;
  evidence: Record<string, unknown>;
  recommendation: string;
}

export interface HtmlAuditInput {
  html: string;
  pageUrl: string;
}

const MAX_HTML_BYTES = 512 * 1024;

function countMatches(source: string, expression: RegExp): number {
  return [...source.matchAll(expression)].length;
}

function firstAttribute(tag: string, attribute: string): string | undefined {
  const escaped = attribute.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = tag.match(new RegExp(`\\b${escaped}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i"));
  return match?.[1] ?? match?.[2] ?? match?.[3];
}

function textContent(markup: string): string {
  return markup.replace(/<[^>]*>/g, " ").replace(/&nbsp;/gi, " ").replace(/&amp;/gi, "&").replace(/\s+/g, " ").trim();
}

/**
 * Analyze a supplied HTML snapshot. This function performs no network access,
 * does not execute scripts, and does not mutate the source website.
 */
export function analyzeHtmlSnapshot(input: HtmlAuditInput): AuditFinding[] {
  if (new TextEncoder().encode(input.html).byteLength > MAX_HTML_BYTES) {
    throw new Error("HTML snapshot exceeds the 512 KiB analysis limit.");
  }

  const html = input.html;
  const findings: AuditFinding[] = [];
  const add = (ruleId: string, severity: AuditSeverity, title: string, evidence: Record<string, unknown>, recommendation: string) => {
    findings.push({ ruleId, severity, title, url: input.pageUrl, evidence, recommendation });
  };

  const titleTags = [...html.matchAll(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/gi)];
  if (titleTags.length === 0) {
    add("META_TITLE_MISSING", "high", "Page title is missing", { titleCount: 0 }, "Add one descriptive, page-specific title element.");
  } else if (titleTags.length > 1) {
    add("META_TITLE_DUPLICATE", "medium", "Multiple title elements found", { titleCount: titleTags.length }, "Keep exactly one title element in the document head.");
  } else {
    const title = textContent(titleTags[0][1]);
    if (!title) add("META_TITLE_EMPTY", "high", "Page title is empty", { titleLength: 0 }, "Write a meaningful title that describes this page.");
    else if (title.length > 60) add("META_TITLE_LONG", "low", "Page title may be too long", { titleLength: title.length }, "Review the title for clarity and avoid unnecessary wording.");
  }

  const descriptions = [...html.matchAll(/<meta\b[^>]*>/gi)]
    .filter(([tag]) => (firstAttribute(tag, "name") ?? "").toLowerCase() === "description");
  if (descriptions.length === 0) {
    add("META_DESCRIPTION_MISSING", "medium", "Meta description is missing", { descriptionCount: 0 }, "Add a concise, unique description summarizing the page.");
  } else if (descriptions.length > 1) {
    add("META_DESCRIPTION_DUPLICATE", "medium", "Multiple meta descriptions found", { descriptionCount: descriptions.length }, "Keep one authoritative meta description.");
  } else {
    const description = firstAttribute(descriptions[0][0], "content") ?? "";
    if (!description.trim()) add("META_DESCRIPTION_EMPTY", "medium", "Meta description is empty", { descriptionLength: 0 }, "Write a useful description for search-result context.");
    else if (description.length > 160) add("META_DESCRIPTION_LONG", "low", "Meta description may be too long", { descriptionLength: description.length }, "Consider shortening the description while preserving its main value.");
  }

  const h1Count = countMatches(html, /<h1\b[^>]*>/gi);
  if (h1Count === 0) add("HEADING_H1_MISSING", "medium", "Main heading (H1) is missing", { h1Count }, "Add a clear primary heading that describes the page.");
  else if (h1Count > 1) add("HEADING_H1_MULTIPLE", "low", "Multiple H1 headings found", { h1Count }, "Review heading hierarchy and use one clear primary page heading where appropriate.");

  const htmlTag = html.match(/<html\b[^>]*>/i)?.[0] ?? "";
  if (!firstAttribute(htmlTag, "lang")) {
    add("HTML_LANG_MISSING", "medium", "Document language is not declared", {}, "Add an appropriate lang attribute to the html element.");
  }

  const viewport = [...html.matchAll(/<meta\b[^>]*>/gi)]
    .some(([tag]) => (firstAttribute(tag, "name") ?? "").toLowerCase() === "viewport");
  if (!viewport) add("MOBILE_VIEWPORT_MISSING", "medium", "Viewport meta tag is missing", {}, "Add a responsive viewport meta tag and test the page on mobile devices.");

  const canonicalCount = [...html.matchAll(/<link\b[^>]*>/gi)]
    .filter(([tag]) => (firstAttribute(tag, "rel") ?? "").toLowerCase().split(/\s+/).includes("canonical")).length;
  if (canonicalCount === 0) add("CANONICAL_MISSING", "low", "Canonical link is missing", {}, "Review whether this page needs a canonical URL and add one when appropriate.");
  else if (canonicalCount > 1) add("CANONICAL_MULTIPLE", "medium", "Multiple canonical links found", { canonicalCount }, "Keep a single canonical link in the document head.");

  const images = [...html.matchAll(/<img\b[^>]*>/gi)].map(([tag]) => tag);
  const missingAlt = images.filter((tag) => firstAttribute(tag, "alt") === undefined).length;
  if (missingAlt > 0) {
    add("IMAGE_ALT_MISSING", "medium", "Images are missing alt attributes", { imageCount: images.length, missingAltCount: missingAlt }, "Add meaningful alt text to informative images; use an empty alt attribute for decorative images.");
  }


  const robotsTags = [...html.matchAll(/<meta\b[^>]*>/gi)]
    .filter(([tag]) => (firstAttribute(tag, "name") ?? "").toLowerCase() === "robots");
  if (robotsTags.length > 1) {
    add("ROBOTS_META_MULTIPLE", "medium", "Multiple robots meta tags found", { count: robotsTags.length }, "Review conflicting robots directives and keep one clear instruction.");
  }
  const robotsContent = robotsTags
    .map(([tag]) => (firstAttribute(tag, "content") ?? "").toLowerCase())
    .join(" ");
  const robotDirectives = robotsContent.split(/[\s,]+/).filter(Boolean);
  if (robotDirectives.includes("noindex") || robotDirectives.includes("none")) {
    add("ROBOTS_NOINDEX", "high", "Page instructs search engines not to index it", { directives: robotDirectives }, "Remove noindex only when this page is intended to appear in search results.");
  }
  if (robotDirectives.includes("nofollow") || robotDirectives.includes("none")) {
    add("ROBOTS_NOFOLLOW", "low", "Page instructs search engines not to follow links", { directives: robotDirectives }, "Review the nofollow directive if search engines should discover links on this page.");
  }

  const jsonLdScripts = [...html.matchAll(/<script\b[^>]*type\s*=\s*(?:"application\/ld\+json"|'application\/ld\+json')[^>]*>([\s\S]*?)<\/script\s*>/gi)];
  if (jsonLdScripts.length === 0) {
    add("STRUCTURED_DATA_MISSING", "low", "No JSON-LD structured data found", {}, "Consider adding relevant, accurate structured data where it describes visible page content.");
  } else {
    jsonLdScripts.forEach((match, index) => {
      try {
        const parsed: unknown = JSON.parse(match[1].trim());
        if (!Array.isArray(parsed) && parsed && typeof parsed === "object") {
          const record = parsed as Record<string, unknown>;
          if (!("@type" in record) && !("@graph" in record)) {
            add("STRUCTURED_DATA_TYPE_MISSING", "medium", "JSON-LD object has no @type or @graph", { scriptIndex: index }, "Add a valid Schema.org @type or an @graph containing typed entities.");
          }
        }
      } catch {
        add("STRUCTURED_DATA_INVALID_JSON", "high", "JSON-LD structured data is not valid JSON", { scriptIndex: index }, "Fix the JSON syntax and validate the structured data before publishing.");
      }
    });
  }

  const ogTags = [...html.matchAll(/<meta\b[^>]*>/gi)].filter(([tag]) =>
    ["og:title", "og:description"].includes((firstAttribute(tag, "property") ?? "").toLowerCase())
  );
  const ogTitle = ogTags.some(([tag]) => (firstAttribute(tag, "property") ?? "").toLowerCase() === "og:title" && !!firstAttribute(tag, "content")?.trim());
  const ogDescription = ogTags.some(([tag]) => (firstAttribute(tag, "property") ?? "").toLowerCase() === "og:description" && !!firstAttribute(tag, "content")?.trim());
  if (!ogTitle || !ogDescription) {
    add("OPEN_GRAPH_INCOMPLETE", "info", "Open Graph social metadata is incomplete", { hasTitle: ogTitle, hasDescription: ogDescription }, "Add accurate og:title and og:description metadata to improve social link previews.");
  }

  const viewportTag = [...html.matchAll(/<meta\b[^>]*>/gi)].find(([tag]) => (firstAttribute(tag, "name") ?? "").toLowerCase() === "viewport");
  if (viewportTag) {
    const viewportContent = (firstAttribute(viewportTag[0], "content") ?? "").toLowerCase();
    if (!viewportContent.includes("width=device-width")) {
      add("MOBILE_VIEWPORT_WIDTH", "low", "Viewport does not declare device width", { content: viewportContent }, "Use width=device-width and test responsive behavior on real mobile viewports.");
    }
  }

  return findings;
}

export interface AnswerReadinessSignal {
  key: string;
  label: string;
  status: "observed" | "not_observed" | "not_tested";
  evidence: string;
  interpretation: string;
}

export interface AnswerReadinessResult {
  measurement: "page_snapshot_evidence_only";
  signals: AnswerReadinessSignal[];
  structured_types: string[];
  named_entities: string[];
  canonical_url: string | null;
}

function collectJsonLdObjects(value: unknown, output: Record<string, unknown>[], depth = 0): void {
  if (depth > 8 || output.length >= 100) return;
  if (Array.isArray(value)) {
    for (const item of value) collectJsonLdObjects(item, output, depth + 1);
    return;
  }
  if (!value || typeof value !== "object") return;
  const record = value as Record<string, unknown>;
  output.push(record);
  if (Array.isArray(record["@graph"])) collectJsonLdObjects(record["@graph"], output, depth + 1);
  if (record.mainEntity && typeof record.mainEntity === "object") collectJsonLdObjects(record.mainEntity, output, depth + 1);
  if (record.author && typeof record.author === "object") collectJsonLdObjects(record.author, output, depth + 1);
  if (record.publisher && typeof record.publisher === "object") collectJsonLdObjects(record.publisher, output, depth + 1);
}

function normalizeSchemaTypes(value: unknown): string[] {
  const values = Array.isArray(value) ? value : [value];
  return values.filter((item): item is string => typeof item === "string").map((item) => item.split("/").pop()?.split("#").pop() ?? item);
}

/**
 * Deterministic answer-readiness evidence checks for a supplied HTML snapshot.
 * This is not an answer-engine ranking, citation prediction or rich-result validator.
 */
export function analyzeAnswerReadiness(input: HtmlAuditInput): AnswerReadinessResult {
  if (new TextEncoder().encode(input.html).byteLength > MAX_HTML_BYTES) {
    throw new Error("HTML snapshot exceeds the 512 KiB analysis limit.");
  }

  const html = input.html;
  const title = textContent(html.match(/<title\\b[^>]*>([\\s\\S]*?)<\\/title\\s*>/i)?.[1] ?? "");
  const metas = [...html.matchAll(/<meta\\b[^>]*>/gi)].map(([tag]) => tag);
  const description = metas.find(([tag]) => (firstAttribute(tag, "name") ?? "").toLowerCase() === "description");
  const descriptionText = description ? firstAttribute(description[0], "content")?.trim() ?? "" : "";
  const h1Count = countMatches(html, /<h1\\b[^>]*>/gi);
  const canonicalTag = [...html.matchAll(/<link\\b[^>]*>/gi)].map(([tag]) => tag).find((tag) =>
    (firstAttribute(tag, "rel") ?? "").toLowerCase().split(/\\s+/).includes("canonical")
  );
  const canonicalUrl = canonicalTag ? firstAttribute(canonicalTag, "href") ?? null : null;

  const scripts = [...html.matchAll(/<script\\b[^>]*type\\s*=\\s*(?:"application\\/ld\\+json"|'application\\/ld\\+json')[^>]*>([\\s\\S]*?)<\\/script\\s*>/gi)];
  const objects: Record<string, unknown>[] = [];
  for (const script of scripts.slice(0, 20)) {
    try { collectJsonLdObjects(JSON.parse(script[1].trim()), objects); } catch { /* invalid JSON-LD is reported by the technical audit */ }
  }

  const types = [...new Set(objects.flatMap((item) => normalizeSchemaTypes(item["@type"])))].sort();
  const allNames = objects.flatMap((item) => {
    const candidate = typeof item.name === "string" ? item.name : typeof item.headline === "string" ? item.headline : "";
    return candidate.trim() ? [candidate.trim().slice(0, 160)] : [];
  });
  const namedEntities = [...new Set(allNames)].slice(0, 20);
  const hasArticle = types.some((type) => ["Article", "NewsArticle", "BlogPosting", "Report", "ScholarlyArticle"].includes(type));
  const hasOrganization = types.some((type) => ["Organization", "LocalBusiness", "Corporation", "EducationalOrganization", "GovernmentOrganization"].includes(type));
  const hasPerson = types.includes("Person");
  const hasAnswerType = types.some((type) => ["FAQPage", "QAPage", "HowTo"].includes(type));
  const hasAuthor = objects.some((item) => {
    const author = item.author;
    return (typeof author === "string" && author.trim().length > 0) ||
      (!!author && typeof author === "object" && !Array.isArray(author) && typeof (author as Record<string, unknown>).name === "string");
  });
  const hasDate = objects.some((item) => typeof item.datePublished === "string" && /^\\d{4}-\\d{2}-\\d{2}/.test(item.datePublished));
  const sameAsCount = objects.reduce((sum, item) => {
    const values = Array.isArray(item.sameAs) ? item.sameAs : typeof item.sameAs === "string" ? [item.sameAs] : [];
    return sum + values.filter((value) => typeof value === "string" && /^https:\\/\\//i.test(value)).length;
  }, 0);

  const signal = (
    key: string, label: string, observed: boolean, evidence: string, interpretation: string
  ): AnswerReadinessSignal => ({
    key, label, status: observed ? "observed" : "not_observed", evidence, interpretation
  });

  const signals: AnswerReadinessSignal[] = [
    signal("page_title", "Descriptive page title", title.length >= 10, title ? `Title length: ${title.length} characters` : "No title element found", "A specific title helps identify the page topic; length alone does not determine visibility."),
    signal("page_description", "Page summary", descriptionText.length >= 40, descriptionText ? `Description length: ${descriptionText.length} characters` : "No meta description found", "A concise summary supplies context, but answer engines may use other page content."),
    signal("primary_heading", "Primary page heading", h1Count > 0, `${h1Count} H1 heading(s) detected`, "A clear heading helps readers and parsers understand the page subject."),
    signal("typed_entity", "Typed structured entity", types.length > 0, types.length ? types.join(", ") : "No valid typed JSON-LD entity parsed", "Structured data can describe entities when it accurately matches visible page content."),
    signal("article_attribution", "Article author and publication date", hasArticle && hasAuthor && hasDate, `Article type: ${hasArticle ? "yes" : "no"}; author: ${hasAuthor ? "yes" : "no"}; publication date: ${hasDate ? "yes" : "no"}`, "Author and date details can help establish who published content and when."),
    signal("organization_entity", "Organization or local business entity", hasOrganization, hasOrganization ? "An organization/business type is present" : "No organization/business type detected", "A truthful organization entity can clarify who operates or publishes the site."),
    signal("person_entity", "Person entity", hasPerson, hasPerson ? "A Person type is present" : "No Person type detected", "A named person entity can clarify authorship or expertise when it is accurate."),
    signal("question_answer_structure", "Question-and-answer structure", hasAnswerType, hasAnswerType ? types.filter((type) => ["FAQPage", "QAPage", "HowTo"].includes(type)).join(", ") : "No FAQPage, QAPage or HowTo type detected", "Use question-and-answer formatting only when it reflects useful, visible page content."),
    signal("entity_linking", "Entity reference links", sameAsCount > 0, `${sameAsCount} HTTPS sameAs link(s) detected`, "Reference links can disambiguate an entity when they point to genuine, authoritative profiles.")
  ];

  return {
    measurement: "page_snapshot_evidence_only",
    signals,
    structured_types: types,
    named_entities: namedEntities,
    canonical_url: canonicalUrl
  };
}

/**
 * Syntax-level normalization only. This is NOT sufficient authorization for
 * outbound requests: the crawler must also resolve DNS, reject non-public IPs,
 * re-check redirects and enforce network egress controls immediately pre-fetch.
 */
export function normalizePublicSiteUrl(input: string): string {
  const url = new URL(input.includes("://") ? input : `https://${input}`);
  if (!["http:", "https:"].includes(url.protocol)) throw new Error("Only HTTP(S) URLs are supported.");
  if (url.username || url.password) throw new Error("URLs containing credentials are not allowed.");
  if (url.port && !["80", "443"].includes(url.port)) throw new Error("Non-standard ports are not supported.");
  const hostname = url.hostname.toLowerCase().replace(/\.$/, "");
  if (!hostname || !hostname.includes(".") || hostname === "localhost" ||
      [".localhost", ".local", ".internal", ".test", ".example", ".invalid", ".onion"].some((suffix) => hostname.endsWith(suffix))) {
    throw new Error("Local or internal hostnames are not allowed.");
  }
  if (hostname.startsWith("[") || /^\d{1,3}(\.\d{1,3}){3}$/.test(hostname)) {
    throw new Error("IP-literal URLs are not accepted; use a public hostname.");
  }
  url.hostname = hostname;
  url.pathname = "/";
  url.search = "";
  url.hash = "";
  return url.origin;
}
