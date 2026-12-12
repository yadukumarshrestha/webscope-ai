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

/**
 * Basic URL normalization only. Network-level SSRF validation must happen
 * again in the crawler immediately before every outbound request.
 */
export function normalizePublicSiteUrl(input: string): string {
  const url = new URL(input.includes("://") ? input : `https://${input}`);
  if (!["http:", "https:"].includes(url.protocol)) throw new Error("Only HTTP(S) URLs are supported.");
  if (url.username || url.password) throw new Error("URLs containing credentials are not allowed.");
  if (url.port && !["80", "443"].includes(url.port)) throw new Error("Non-standard ports are not supported.");
  if (url.pathname !== "/" || url.search || url.hash) {
    url.pathname = "/";
    url.search = "";
    url.hash = "";
  }
  return url.origin;
}
