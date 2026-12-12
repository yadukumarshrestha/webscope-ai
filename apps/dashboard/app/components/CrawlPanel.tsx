"use client";

import { useCallback, useEffect, useState } from "react";
import { Activity, AlertCircle, CheckCircle2, ExternalLink, FileText, LoaderCircle, RefreshCw, ShieldCheck } from "lucide-react";

type Site = {
  id: string;
  hostname: string;
  canonical_url: string;
  verification_status: "verified" | "unverified";
};

type CrawlRun = {
  id: string;
  status: string;
  provider?: string;
  page_limit?: number;
  pages_crawled?: number;
  issue_count?: number;
  total_urls?: number;
  error_code?: string | null;
  created_at?: string;
};

type CrawlPage = {
  url: string;
  crawl_status: string;
  http_status: number | null;
  title: string | null;
  description: string | null;
  word_count: number;
  h1_count: number;
};

type CrawlIssue = {
  url: string;
  rule_id: string;
  severity: string;
  title: string;
  recommendation: string;
};

type CrawlDetail = {
  audit_run: CrawlRun;
  pages?: CrawlPage[];
  issues?: CrawlIssue[];
  robots?: Array<{ origin: string; state: string; status?: number }>;
};

type Props = {
  workspaceId: string;
  site: Site;
  canManage: boolean;
};

const API_BASE = (process.env.NEXT_PUBLIC_API_BASE_URL ?? "").trim().replace(/\/$/, "");

async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set("Accept", "application/json");
  if (init.body) headers.set("Content-Type", "application/json");
  const response = await fetch(`${API_BASE}${path}`, {
    ...init, headers, credentials: "include", cache: "no-store"
  });
  if (!response.ok) {
    let message = `Request failed (${response.status})`;
    try { const body = await response.json() as { message?: string }; message = body.message || message; } catch {}
    throw new Error(message);
  }
  return response.json() as Promise<T>;
}

export function CrawlPanel({ workspaceId, site, canManage }: Props) {
  const [runs, setRuns] = useState<CrawlRun[]>([]);
  const [detail, setDetail] = useState<CrawlDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [linkSummary, setLinkSummary] = useState<{ link_count: number; unique_targets: number; source_pages: number; nofollow_count: number } | null>(null);
  const [internalLinks, setInternalLinks] = useState<Array<{ source_url: string; target_url: string; anchor_text: string | null; rel_nofollow: number }>>([]);
  const [linksLoading, setLinksLoading] = useState(false);

  const base = `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/sites/${encodeURIComponent(site.id)}/crawls`;

  const loadHistory = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const result = await api<{ crawls: CrawlRun[] }>(base);
      setRuns(result.crawls);
      const active = result.crawls.find((run) => ["queued", "running"].includes(run.status));
      if (active) {
        const current = await api<CrawlDetail>(`${base}/${encodeURIComponent(active.id)}`);
        setDetail(current);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load audit history.");
    } finally {
      setLoading(false);
    }
  }, [base]);

  useEffect(() => { void loadHistory(); }, [loadHistory]);

  const startAudit = async () => {
    setLoading(true);
    setError("");
    setNotice("");
    try {
      const result = await api<{ audit_run: CrawlRun }>(base, {
        method: "POST",
        body: JSON.stringify({ page_limit: 5, source: "all" })
      });
      setDetail({ audit_run: result.audit_run });
      setLinkSummary(null);
      setInternalLinks([]);
      setNotice("Audit job queued. Refresh results to check progress.");
      await loadHistory();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not start the audit.");
    } finally {
      setLoading(false);
    }
  };

  const loadInternalLinks = async (runId: string) => {
    setLinksLoading(true);
    setError("");
    try {
      const result = await api<{
        summary: { link_count: number; unique_targets: number; source_pages: number; nofollow_count: number };
        links: Array<{ source_url: string; target_url: string; anchor_text: string | null; rel_nofollow: number }>;
      }>(`${base}/${encodeURIComponent(runId)}/links`);
      setLinkSummary(result.summary);
      setInternalLinks(result.links);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load internal links.");
    } finally {
      setLinksLoading(false);
    }
  };

  const downloadCsv = async (runId: string) => {
    setLoading(true);
    setError("");
    try {
      const response = await fetch(`${API_BASE}${base}/${encodeURIComponent(runId)}/export.csv`, {
        credentials: "include",
        cache: "no-store"
      });
      if (!response.ok) {
        let message = `CSV export failed (${response.status})`;
        try { const body = await response.json() as { message?: string }; message = body.message || message; } catch {}
        throw new Error(message);
      }
      const blob = await response.blob();
      const objectUrl = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = objectUrl;
      anchor.download = `webscope-audit-${runId}.csv`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(objectUrl);
      setNotice("Audit CSV downloaded.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not download the audit report.");
    } finally {
      setLoading(false);
    }
  };

  const refreshRun = async (runId: string) => {
    setLoading(true);
    setError("");
    try {
      const result = await api<CrawlDetail>(`${base}/${encodeURIComponent(runId)}`);
      setDetail(result);
      setLinkSummary(null);
      setInternalLinks([]);
      if (result.audit_run.status === "completed") await loadInternalLinks(runId);
      const history = await api<{ crawls: CrawlRun[] }>(base);
      setRuns(history.crawls);
      setNotice(result.audit_run.status === "completed"
        ? `Audit completed: ${result.audit_run.pages_crawled ?? 0} pages and ${result.audit_run.issue_count ?? 0} findings.`
        : `Current crawl status: ${result.audit_run.status}.`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not retrieve crawl results.");
    } finally {
      setLoading(false);
    }
  };

  const terminal = detail && !["queued", "running"].includes(detail.audit_run.status);

  return (
    <section className="crawl-panel">
      <div className="crawl-panel-heading">
        <div>
          <strong>Live technical audit</strong>
          <span>Cloudflare Browser Run · robots-aware · static HTML</span>
        </div>
        {canManage && site.verification_status === "verified" ? (
          <button className="primary-small" disabled={loading} onClick={() => void startAudit()}>
            {loading ? <LoaderCircle className="spin" size={13}/> : <Activity size={13}/>} Start audit
          </button>
        ) : (
          <span className="site-muted">{site.verification_status === "verified" ? "Viewer access" : "Verify ownership first"}</span>
        )}
      </div>
      <div className="crawl-panel-actions">
        <button className="text-link" disabled={loading} onClick={() => void loadHistory()}>
          {loading ? <LoaderCircle className="spin" size={12}/> : <RefreshCw size={12}/>} Refresh history
        </button>
      </div>
      {error && <p className="inline-error"><AlertCircle size={13}/>{error}</p>}
      {notice && <p className="inline-success"><CheckCircle2 size={13}/>{notice}</p>}
      {runs.slice(0, 3).map((run) => (
        <div className="crawl-run-row" key={run.id}>
          <span><strong>{run.status}</strong> · {run.pages_crawled ?? 0} pages · {run.issue_count ?? 0} findings</span>
          <button className="text-link" disabled={loading} onClick={() => void refreshRun(run.id)}>View / refresh</button>
        </div>
      ))}
      {runs.length === 0 && <p className="site-muted">No live audit jobs yet.</p>}
      {detail && (
        <div className="crawl-result">
          <div className="crawl-result-heading">
            <strong>Latest audit · {detail.audit_run.status}</strong>
            <span>{detail.audit_run.pages_crawled ?? 0} pages · {detail.audit_run.issue_count ?? 0} findings</span>
          </div>
          {detail.robots?.map((robot, index) => (
            <div className="crawl-robots" key={`${robot.origin}-${index}`}>
              <ShieldCheck size={12}/>{robot.origin} · robots.txt {robot.state}{robot.status ? ` · HTTP ${robot.status}` : ""}
            </div>
          ))}
          {detail.pages?.slice(0, 10).map((page) => (
            <div className="crawl-page-row" key={page.url}>
              <span>
                <strong>{page.title || page.url}</strong>
                <small>{page.http_status ?? page.crawl_status} · {page.word_count} words · {page.h1_count} H1</small>
              </span>
              <a href={page.url} target="_blank" rel="noreferrer" aria-label="Open crawled page"><ExternalLink size={12}/></a>
            </div>
          ))}
          {detail.issues?.slice(0, 12).map((issue, index) => (
            <div className="crawl-issue-row" key={`${issue.rule_id}-${index}`}>
              <span className={`severity severity-${issue.severity}`}>{issue.severity}</span>
              <div><strong>{issue.title}</strong><small>{issue.rule_id} · {issue.recommendation}</small></div>
            </div>
          ))}
          {detail.audit_run.status === "completed" && (
            <div className="crawl-export-row">
              <button className="outline-button" disabled={loading} onClick={() => void downloadCsv(detail.audit_run.id)}>
                <FileText size={12}/> Download CSV report
              </button>
              <button className="text-link" disabled={linksLoading} onClick={() => void loadInternalLinks(detail.audit_run.id)}>
                {linksLoading ? <LoaderCircle className="spin" size={12}/> : <ExternalLink size={12}/>} {linkSummary ? "Refresh link graph" : "Load internal link graph"}
              </button>
            </div>
          )}
          {linkSummary && (
            <div className="crawl-link-summary">
              <strong>Internal link graph</strong>
              <span>{linkSummary.link_count} links · {linkSummary.unique_targets} unique target URLs · {linkSummary.source_pages} source pages · {linkSummary.nofollow_count} nofollow</span>
              {internalLinks.slice(0, 15).map((link, index) => (
                <div className="crawl-link-row" key={`${link.source_url}-${link.target_url}-${index}`}>
                  <span><small>From</small>{link.source_url}</span>
                  <span><small>To</small>{link.target_url}{link.anchor_text ? ` · ${link.anchor_text}` : ""}{link.rel_nofollow ? " · nofollow" : ""}</span>
                </div>
              ))}
              <small className="site-muted">Same-host links extracted from returned HTML only; this is not a complete graph if the crawl hit its page limit.</small>
            </div>
          )}
          {!terminal && (
            <button className="text-link" disabled={loading} onClick={() => void refreshRun(detail.audit_run.id)}>
              Check crawl progress
            </button>
          )}
        </div>
      )}
      <p className="audit-privacy-note">Ownership verification required · Same registered hostname only · 5 pages default · No CMS login or website writes</p>
    </section>
  );
}
