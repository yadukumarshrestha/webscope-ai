"use client";

import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import {
  Activity, ArrowUpRight, Bot, CheckCircle2, CircleAlert, ExternalLink,
  FileText, Globe2, Gauge, LoaderCircle, LockKeyhole, Plus, RefreshCw, Search,
  ShieldCheck, Sparkles, Upload, X
} from "lucide-react";
import { analyzeAnswerReadiness, analyzeHtmlSnapshot, normalizePublicSiteUrl, type AuditFinding, type AnswerReadinessResult } from "@webscope/core";
import { CrawlPanel } from "./components/CrawlPanel";
import { ResearchWorkbench } from "./components/ResearchWorkbench";
import { WorkspaceGovernance } from "./components/WorkspaceGovernance";

type User = { id: string; email: string; displayName: string };
type Workspace = { id: string; name: string; role: "owner" | "admin" | "analyst" | "viewer" };
type Site = {
  id: string;
  hostname: string;
  canonical_url: string;
  label: string | null;
  verification_status: "unverified" | "verified";
  created_at?: string;
  gsc_status: string | null;
  gsc_property: string | null;
  verification_token: string | null;
  verification_method: string;
  verified_at: string | null;
  last_synced_at: string | null;
};
type GscProperty = { site_url: string; permission_level: string };
type GscQueryRow = { keys?: string[]; clicks?: number; impressions?: number; ctr?: number; position?: number };
type GscReport = {
  sync_run: { id: string; status: string; row_count: number; source: string; data_state: string };
  start_date: string;
  end_date: string;
  rows: GscQueryRow[];
};
type GscSyncRun = {
  id: string;
  dimension: string;
  start_date: string;
  end_date: string;
  status: "running" | "completed" | "failed";
  row_count: number;
  created_at: string;
};
type AuthState = "loading" | "signed_out" | "ready" | "config_required" | "error";
type ApiErrorBody = { error?: string; message?: string };

const API_BASE = (process.env.NEXT_PUBLIC_API_BASE_URL ?? "").trim().replace(/\/$/, "");
const apiUrl = (path: string) => `${API_BASE}${path}`;

async function apiRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set("Accept", "application/json");
  if (init.body) headers.set("Content-Type", "application/json");

  const response = await fetch(apiUrl(path), {
    ...init,
    headers,
    credentials: "include",
    cache: "no-store",
    redirect: "follow"
  });

  if (!response.ok) {
    let detail: ApiErrorBody = {};
    try { detail = await response.json() as ApiErrorBody; } catch { /* non-JSON gateway response */ }
    const error = new Error(detail.message || `Request failed with status ${response.status}`);
    Object.assign(error, { status: response.status, code: detail.error });
    throw error;
  }

  return response.json() as Promise<T>;
}

const modules = [
  { name: "Technical SEO", detail: "Robots-aware crawls, metadata and page findings", icon: Gauge, status: "Available" },
  { name: "Search Console", detail: "Read-only query snapshots and saved reports", icon: Search, status: "Available" },
  { name: "Keyword Lab", detail: "Keyword lists and heuristic intent classification", icon: Sparkles, status: "Manual input" },
  { name: "Competitor Intel", detail: "Register public competitor domains", icon: Globe2, status: "Registry" },
  { name: "GEO Monitor", detail: "Sampled answer-engine observations", icon: Activity, status: "Manual evidence" },
  { name: "AEO Studio", detail: "Answer-readiness and citation observations", icon: FileText, status: "Manual evidence" },
  { name: "Content Intel", detail: "Page-level content and technical signals", icon: FileText, status: "Evidence-based" },
  { name: "Indexing", detail: "Distinguish crawlability from measured indexing", icon: Search, status: "Partial" },
  { name: "Browser Research", detail: "Public-web research through Cloudflare Browser Run", icon: Globe2, status: "Optional provider" },
  { name: "SEO Strategy", detail: "Prioritize actions from saved evidence", icon: Bot, status: "Evidence-based" }
];

export default function Home() {
  const [authState, setAuthState] = useState<AuthState>("loading");
  const [user, setUser] = useState<User | null>(null);
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [selectedWorkspaceId, setSelectedWorkspaceId] = useState("");
  const [sites, setSites] = useState<Site[]>([]);
  const [loadingSites, setLoadingSites] = useState(false);
  const [busySiteId, setBusySiteId] = useState("");
  const [gscProperties, setGscProperties] = useState<Record<string, GscProperty[]>>({});
  const [gscSelections, setGscSelections] = useState<Record<string, string>>({});
  const [loadingPropertiesFor, setLoadingPropertiesFor] = useState("");
  const [queryReports, setQueryReports] = useState<Record<string, GscReport>>({});
  const [syncHistory, setSyncHistory] = useState<Record<string, GscSyncRun[]>>({});
  const [loadingHistoryFor, setLoadingHistoryFor] = useState("");
  const [loadingReportFor, setLoadingReportFor] = useState("");
  const [workspaceName, setWorkspaceName] = useState("");
  const [siteUrl, setSiteUrl] = useState("");
  const [siteLabel, setSiteLabel] = useState("");
  const [showWorkspaceForm, setShowWorkspaceForm] = useState(false);
  const [showSiteForm, setShowSiteForm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [errorMessage, setErrorMessage] = useState("");
  const [auditPageUrl, setAuditPageUrl] = useState("");
  const [auditFileName, setAuditFileName] = useState("");
  const [auditFindings, setAuditFindings] = useState<AuditFinding[]>([]);
  const [answerReadiness, setAnswerReadiness] = useState<AnswerReadinessResult | null>(null);
  const [auditFileBusy, setAuditFileBusy] = useState(false);

  const selectedWorkspace = useMemo(
    () => workspaces.find((workspace) => workspace.id === selectedWorkspaceId) ?? null,
    [workspaces, selectedWorkspaceId]
  );

  const loadSites = useCallback(async (workspaceId: string) => {
    setLoadingSites(true);
    try {
      const result = await apiRequest<{ sites: Site[] }>(`/api/v1/workspaces/${encodeURIComponent(workspaceId)}/sites`);
      setSites(result.sites);
    } catch (error) {
      setSites([]);
      setErrorMessage(error instanceof Error ? error.message : "Could not load websites.");
    } finally {
      setLoadingSites(false);
    }
  }, []);

  const refreshSession = useCallback(async () => {
    setAuthState("loading");
    setErrorMessage("");
    setMessage("");
    try {
      const identity = await apiRequest<{ user: User }>("/api/v1/me");
      const result = await apiRequest<{ workspaces: Workspace[] }>("/api/v1/workspaces");
      setUser(identity.user);
      setWorkspaces(result.workspaces);
      const callbackWorkspace = new URLSearchParams(window.location.search).get("workspace");
      setSelectedWorkspaceId((current) =>
        callbackWorkspace && result.workspaces.some((workspace) => workspace.id === callbackWorkspace)
          ? callbackWorkspace
          : current && result.workspaces.some((workspace) => workspace.id === current)
            ? current
            : result.workspaces[0]?.id ?? ""
      );
      setAuthState("ready");
    } catch (error) {
      const status = typeof error === "object" && error !== null && "status" in error
        ? Number((error as { status: unknown }).status)
        : 0;
      setUser(null);
      setWorkspaces([]);
      setSites([]);
      if (status === 401) {
        setAuthState("signed_out");
        setErrorMessage("Sign in through the protected API to continue.");
      } else if (status === 503) {
        setAuthState("config_required");
        setErrorMessage("Cloudflare Access or the D1 database is not configured yet.");
      } else {
        setAuthState("error");
        setErrorMessage(error instanceof Error ? error.message : "The API could not be reached.");
      }
    }
  }, []);

  useEffect(() => { void refreshSession(); }, [refreshSession]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const result = params.get("gsc");
    if (!result) return;
    const messages: Record<string, string> = {
      connected: "Google Search Console connected. Load the available properties for this website.",
      denied: "Google Search Console permission was declined.",
      expired: "The Google connection request expired. Start the connection again.",
      forbidden: "Your workspace access changed before Google finished connecting.",
      site_missing: "The website was removed before Google finished connecting.",
      not_configured: "Google OAuth is not fully configured on the API.",
      token_exchange_failed: "Google could not complete the authorization exchange. Try connecting again.",
      scope_missing: "Google did not grant the required read-only Search Console permission. Connect again and approve the requested permission.",
      callback_failed: "Google connection could not be completed. Try again."
    };
    const text = messages[result] ?? "Google Search Console connection returned an unexpected status.";
    if (result === "connected") setMessage(text);
    else setErrorMessage(text);
    params.delete("gsc");
    params.delete("site");
    params.delete("workspace");
    const suffix = params.toString();
    window.history.replaceState({}, "", `${window.location.pathname}${suffix ? `?${suffix}` : ""}`);
  }, []);

  useEffect(() => {
    if (authState === "ready" && selectedWorkspaceId) void loadSites(selectedWorkspaceId);
    else setSites([]);
  }, [authState, selectedWorkspaceId, loadSites]);

  const analyzeLocalHtmlFile = async (file?: File) => {
    if (!file) return;
    setErrorMessage("");
    setMessage("");
    setAuditFileBusy(true);
    try {
      if (!/\.html?$/i.test(file.name)) throw new Error("Choose an .html or .htm file.");
      if (file.size > 512 * 1024) throw new Error("The HTML file must be 512 KiB or smaller.");
      if (!auditPageUrl.trim()) throw new Error("Enter the page URL represented by this HTML file.");
      normalizePublicSiteUrl(auditPageUrl.trim());
      const pageUrl = new URL(auditPageUrl.trim().includes("://") ? auditPageUrl.trim() : `https://${auditPageUrl.trim()}`).toString();
      const html = await file.text();
      const findings = analyzeHtmlSnapshot({ html, pageUrl });
      const readiness = analyzeAnswerReadiness({ html, pageUrl });
      setAuditFileName(file.name);
      setAuditFindings(findings);
      setAnswerReadiness(readiness);
      setMessage(`Local audit complete: ${findings.length} finding(s). The file stayed in this browser and was not uploaded.`);
    } catch (error) {
      setAuditFindings([]);
      setAnswerReadiness(null);
      setErrorMessage(error instanceof Error ? error.message : "Could not analyze the HTML file.");
    } finally {
      setAuditFileBusy(false);
    }
  };

  const beginAccessLogin = () => {
    // A top-level navigation is required so Cloudflare Access can complete its login redirect.
    window.open(apiUrl("/api/v1/me"), "_blank", "noopener,noreferrer");
    setMessage("Complete Cloudflare Access sign-in in the new tab, then return here and select Refresh.");
  };

  const createWorkspace = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!workspaceName.trim()) return;
    setBusy(true);
    setErrorMessage("");
    setMessage("");
    try {
      const result = await apiRequest<{ workspace: Workspace }>("/api/v1/workspaces", {
        method: "POST",
        body: JSON.stringify({ name: workspaceName.trim() })
      });
      setWorkspaces((current) => [result.workspace, ...current]);
      setSelectedWorkspaceId(result.workspace.id);
      setWorkspaceName("");
      setShowWorkspaceForm(false);
      setMessage("Workspace created.");
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "Workspace creation failed.");
    } finally {
      setBusy(false);
    }
  };

  const registerSite = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!selectedWorkspaceId || !siteUrl.trim()) return;
    setBusy(true);
    setErrorMessage("");
    setMessage("");
    try {
      const result = await apiRequest<{ site: Site }>(
        `/api/v1/workspaces/${encodeURIComponent(selectedWorkspaceId)}/sites`,
        {
          method: "POST",
          body: JSON.stringify({ url: siteUrl.trim(), label: siteLabel.trim() || undefined })
        }
      );
      setSites((current) => [result.site, ...current]);
      setSiteUrl("");
      setSiteLabel("");
      setShowSiteForm(false);
      setMessage("Website added to this workspace. No request has been made to the website itself.");
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "Website registration failed.");
    } finally {
      setBusy(false);
    }
  };

  const copyText = async (value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setMessage("Copied to clipboard.");
    } catch {
      setErrorMessage("Clipboard access is unavailable. Select and copy the DNS value manually.");
    }
  };

  const generateVerificationToken = async (siteId: string) => {
    if (!selectedWorkspaceId) return;
    setBusySiteId(siteId);
    setErrorMessage("");
    try {
      const result = await apiRequest<{ verification_token: string }>(
        `/api/v1/workspaces/${encodeURIComponent(selectedWorkspaceId)}/sites/${encodeURIComponent(siteId)}/verification-token`,
        { method: "POST", body: JSON.stringify({}) }
      );
      setSites((current) => current.map((site) => site.id === siteId
        ? { ...site, verification_token: result.verification_token, verification_status: "unverified", verified_at: null }
        : site));
      setMessage("DNS ownership challenge generated.");
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "Could not generate the verification challenge.");
    } finally {
      setBusySiteId("");
    }
  };

  const verifySiteOwnership = async (siteId: string) => {
    if (!selectedWorkspaceId) return;
    setBusySiteId(siteId);
    setErrorMessage("");
    setMessage("");
    try {
      const result = await apiRequest<{ verified: boolean; message?: string }>(
        `/api/v1/workspaces/${encodeURIComponent(selectedWorkspaceId)}/sites/${encodeURIComponent(siteId)}/verify`,
        { method: "POST", body: JSON.stringify({}) }
      );
      if (result.verified) {
        await loadSites(selectedWorkspaceId);
        setMessage("Website ownership verified. The site is now eligible for future verified-site features.");
      } else {
        setMessage(result.message || "DNS record not found yet. Add the TXT record and retry after propagation.");
      }
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "DNS ownership verification failed.");
    } finally {
      setBusySiteId("");
    }
  };

  const connectSearchConsole = async (siteId: string) => {
    if (!selectedWorkspaceId) return;
    setBusySiteId(siteId);
    setErrorMessage("");
    setMessage("");
    try {
      const result = await apiRequest<{ authorization_url: string }>(
        `/api/v1/workspaces/${encodeURIComponent(selectedWorkspaceId)}/sites/${encodeURIComponent(siteId)}/gsc/connect`,
        { method: "POST", body: JSON.stringify({}) }
      );
      window.location.assign(result.authorization_url);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "Could not start Google authorization.");
      setBusySiteId("");
    }
  };

  const loadGscProperties = async (siteId: string) => {
    if (!selectedWorkspaceId) return;
    setLoadingPropertiesFor(siteId);
    setErrorMessage("");
    try {
      const result = await apiRequest<{ properties: GscProperty[]; selected_property: string | null }>(
        `/api/v1/workspaces/${encodeURIComponent(selectedWorkspaceId)}/sites/${encodeURIComponent(siteId)}/gsc/properties`
      );
      setGscProperties((current) => ({ ...current, [siteId]: result.properties }));
      setGscSelections((current) => ({
        ...current,
        [siteId]: result.selected_property ?? result.properties[0]?.site_url ?? ""
      }));
      if (result.properties.length === 0) setMessage("This Google account has no Search Console properties available to this user.");
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "Could not load Search Console properties.");
    } finally {
      setLoadingPropertiesFor("");
    }
  };

  const saveGscProperty = async (siteId: string) => {
    if (!selectedWorkspaceId || !gscSelections[siteId]) return;
    setBusySiteId(siteId);
    setErrorMessage("");
    try {
      await apiRequest(
        `/api/v1/workspaces/${encodeURIComponent(selectedWorkspaceId)}/sites/${encodeURIComponent(siteId)}/gsc/property`,
        { method: "POST", body: JSON.stringify({ site_url: gscSelections[siteId] }) }
      );
      await loadSites(selectedWorkspaceId);
      setMessage("Search Console property selected. Performance data can now be queried.");
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "Could not select this Search Console property.");
    } finally {
      setBusySiteId("");
    }
  };

  const loadSyncHistory = async (siteId: string) => {
    if (!selectedWorkspaceId) return;
    setLoadingHistoryFor(siteId);
    setErrorMessage("");
    try {
      const history = await apiRequest<{ sync_runs: GscSyncRun[] }>(
        `/api/v1/workspaces/${encodeURIComponent(selectedWorkspaceId)}/sites/${encodeURIComponent(siteId)}/gsc/sync-runs`
      );
      setSyncHistory((current) => ({ ...current, [siteId]: history.sync_runs }));
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "Could not load saved reports.");
    } finally {
      setLoadingHistoryFor("");
    }
  };

  const viewSavedSnapshot = async (siteId: string, syncRunId: string) => {
    if (!selectedWorkspaceId) return;
    setLoadingReportFor(siteId);
    setErrorMessage("");
    try {
      const result = await apiRequest<GscReport>(
        `/api/v1/workspaces/${encodeURIComponent(selectedWorkspaceId)}/sites/${encodeURIComponent(siteId)}/gsc/sync-runs/${encodeURIComponent(syncRunId)}/rows`
      );
      setQueryReports((current) => ({ ...current, [siteId]: result }));
      setMessage("Loaded the saved Search Console snapshot from WebScope storage.");
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "Could not load the saved report.");
    } finally {
      setLoadingReportFor("");
    }
  };

  const loadQueryReport = async (siteId: string) => {
    if (!selectedWorkspaceId) return;
    const dateAtOffset = (days: number) => {
      const date = new Date();
      date.setUTCDate(date.getUTCDate() - days);
      return date.toISOString().slice(0, 10);
    };
    const startDate = dateAtOffset(30);
    const endDate = dateAtOffset(3);
    setLoadingReportFor(siteId);
    setErrorMessage("");
    try {
      const result = await apiRequest<GscReport>(
        `/api/v1/workspaces/${encodeURIComponent(selectedWorkspaceId)}/sites/${encodeURIComponent(siteId)}/gsc/sync`,
        {
          method: "POST",
          body: JSON.stringify({ start_date: startDate, end_date: endDate, dimension: "query" })
        }
      );
      setQueryReports((current) => ({ ...current, [siteId]: result }));
      try {
        const history = await apiRequest<{ sync_runs: GscSyncRun[] }>(
          `/api/v1/workspaces/${encodeURIComponent(selectedWorkspaceId)}/sites/${encodeURIComponent(siteId)}/gsc/sync-runs`
        );
        setSyncHistory((current) => ({ ...current, [siteId]: history.sync_runs }));
      } catch {
        // The report itself is already saved; history is an optional secondary view.
      }
      await loadSites(selectedWorkspaceId);
      setMessage(`Saved ${result.sync_run.row_count} Search Console query rows to this workspace.`);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "Could not save the Search Console report.");
    } finally {
      setLoadingReportFor("");
    }
  };

  return (
    <main className="shell">
      <aside className="sidebar">
        <a className="brand" href="#"><span className="brand-mark">W</span><span>webscope<span className="brand-ai">.ai</span></span></a>
        <div className="workspace-label">WORKSPACE</div>
        {authState === "ready" && workspaces.length > 0 ? (
          <select
            aria-label="Select workspace"
            className="workspace-select"
            value={selectedWorkspaceId}
            onChange={(event) => setSelectedWorkspaceId(event.target.value)}
          >
            {workspaces.map((workspace) => <option key={workspace.id} value={workspace.id}>{workspace.name}</option>)}
          </select>
        ) : (
          <div className="workspace"><Globe2 size={17} /> {authState === "ready" ? "No workspace yet" : "Account not connected"}</div>
        )}
        <nav>
          <a className="nav-item active" href="#"><Activity size={17} /> Overview</a>
          <a className="nav-item" href="#sites"><Globe2 size={17} /> Websites</a>
          <a className="nav-item" href="#modules"><Search size={17} /> SEO intelligence</a>
          <a className="nav-item" href="#research"><Bot size={17} /> Research & agents</a>
        </nav>
        <div className="sidebar-bottom"><ShieldCheck size={16} /> Read-only by design</div>
      </aside>

      <section className="main">
        <header className="topbar">
          <div><span className="eyebrow">WEBSITE INTELLIGENCE PLATFORM</span><h1>Good morning.</h1><p>Your web presence, understood.</p></div>
          <div className="top-actions">
            <span className={authState === "ready" ? "status-dot" : "status-dot status-dot-muted"} />
            {authState === "ready" ? user?.email : "Access not connected"}
            <button className="avatar" title={user?.displayName ?? "WebScope account"}>{user?.displayName?.slice(0, 1).toUpperCase() ?? "W"}</button>
          </div>
        </header>

        {authState !== "ready" && (
          <section className={authState === "config_required" ? "connection-panel warning-panel" : "connection-panel"}>
            <div className="connection-icon"><LockKeyhole size={19}/></div>
            <div className="connection-copy">
              <strong>{authState === "loading" ? "Checking your secure session" : authState === "config_required" ? "Cloud connection needs setup" : authState === "signed_out" ? "Connect your account" : "API connection unavailable"}</strong>
              <p>{authState === "loading" ? "Checking the protected API and workspace database." : authState === "config_required" ? "Set the Cloudflare Access team domain, application AUD and D1 binding before sign-in can work." : authState === "signed_out" ? "WebScope uses Cloudflare Access for authentication. No password is stored by this dashboard." : errorMessage || "Check the API address and try again."}</p>
              {authState === "signed_out" && <button className="primary-small" onClick={beginAccessLogin}><LockKeyhole size={14}/> Sign in with Cloudflare Access <ExternalLink size={13}/></button>}
              {authState === "config_required" && <a className="text-link" href="https://github.com/yadukumarshrestha/webscope-ai/blob/main/docs/AUTHENTICATION-AND-WORKSPACES.md" target="_blank" rel="noreferrer">Open setup instructions <ArrowUpRight size={13}/></a>}
            </div>
            <button className="icon-button" onClick={() => void refreshSession()} aria-label="Refresh connection"><RefreshCw size={16}/></button>
          </section>
        )}

        {(message || errorMessage) && (
          <div className={errorMessage ? "notice notice-error" : "notice"}>
            {errorMessage ? <CircleAlert size={15}/> : <CheckCircle2 size={15}/>}
            <span>{errorMessage || message}</span>
            <button onClick={() => { setMessage(""); setErrorMessage(""); }} aria-label="Dismiss notification"><X size={14}/></button>
          </div>
        )}

        <section className="hero">
          <div className="hero-copy"><span className="pill"><Sparkles size={13}/> UNIVERSAL SEO INTELLIGENCE</span><h2>See your website<br/><em>from every angle.</em></h2><p>One workspace for technical SEO, search performance, answer engines and actionable growth insights — whatever your website is built with.</p><a className="primary-button" href="#sites">Explore your websites <ArrowUpRight size={16}/></a></div>
          <div className="hero-art" aria-hidden="true"><div className="orbit orbit-one"/><div className="orbit orbit-two"/><div className="planet"><Globe2 size={54}/></div><span className="orbit-tag tag-a">SEO</span><span className="orbit-tag tag-b">GEO</span><span className="orbit-tag tag-c">AEO</span><span className="orbit-tag tag-d">DATA</span></div>
        </section>

        <section className="section-head" id="sites">
          <div><span className="eyebrow">YOUR WORKSPACE</span><h2>Websites</h2><p>{selectedWorkspace ? `Sites in ${selectedWorkspace.name}` : "Connect your account and create a workspace to manage websites."}</p></div>
          <div className="section-actions">
            {authState === "ready" && <button className="outline-button" onClick={() => setShowWorkspaceForm((value) => !value)}><Plus size={14}/> New workspace</button>}
            {authState === "ready" && selectedWorkspace && selectedWorkspace.role !== "viewer" && <button className="outline-button outline-primary" onClick={() => setShowSiteForm((value) => !value)}><Plus size={14}/> Add website</button>}
          </div>
        </section>

        {showWorkspaceForm && (
          <form className="inline-form" onSubmit={createWorkspace}>
            <label htmlFor="workspace-name">Workspace name</label>
            <input id="workspace-name" value={workspaceName} onChange={(event) => setWorkspaceName(event.target.value)} minLength={2} maxLength={80} placeholder="e.g. My SEO projects" required/>
            <button className="primary-small" disabled={busy}>{busy ? <LoaderCircle className="spin" size={14}/> : <Plus size={14}/>} Create workspace</button>
            <button type="button" className="icon-button" onClick={() => setShowWorkspaceForm(false)} aria-label="Cancel"><X size={15}/></button>
          </form>
        )}

        {showSiteForm && (
          <form className="inline-form site-form" onSubmit={registerSite}>
            <div className="form-field"><label htmlFor="site-url">Public website URL</label><input id="site-url" type="url" value={siteUrl} onChange={(event) => setSiteUrl(event.target.value)} maxLength={2048} placeholder="https://example.com" required/></div>
            <div className="form-field"><label htmlFor="site-label">Label <span>(optional)</span></label><input id="site-label" value={siteLabel} onChange={(event) => setSiteLabel(event.target.value)} maxLength={80} placeholder="Main website"/></div>
            <button className="primary-small" disabled={busy}>{busy ? <LoaderCircle className="spin" size={14}/> : <Plus size={14}/>} Add website</button>
            <button type="button" className="icon-button" onClick={() => setShowSiteForm(false)} aria-label="Cancel"><X size={15}/></button>
            <p className="form-footnote">Registration stores the hostname only. It does not crawl, change or write to the website.</p>
          </form>
        )}

        {authState === "ready" && workspaces.length === 0 && (
          <div className="empty-site empty-workspace">
            <div className="empty-icon"><Globe2 size={23}/></div>
            <div><strong>Create your first workspace</strong><p>Keep each website portfolio and its reports separate.</p></div>
            <button className="primary-small" onClick={() => setShowWorkspaceForm(true)}><Plus size={14}/> Create workspace</button>
          </div>
        )}

        {authState === "ready" && workspaces.length > 0 && (
          <div className="site-list">
            {loadingSites ? <div className="empty-site"><LoaderCircle className="spin" size={18}/> Loading websites…</div> :
              sites.length === 0 ? (
                <div className="empty-site">
                  <div className="empty-icon"><Globe2 size={23}/></div>
                  <div><strong>No websites in this workspace</strong><p>Add a public website to prepare for a read-only technical audit.</p></div>
                  <button className="text-link" onClick={() => setShowSiteForm(true)}>Add your first site <ArrowUpRight size={13}/></button>
                </div>
              ) : sites.map((site) => (
                <article className="site-card" key={site.id}>
                  <div className="site-row">
                    <div className="site-avatar"><Globe2 size={19}/></div>
                    <div className="site-details"><strong>{site.label || site.hostname}</strong><a href={site.canonical_url} target="_blank" rel="noreferrer">{site.canonical_url} <ExternalLink size={11}/></a>{site.last_synced_at && <span className="site-last-sync">GSC last synced · {new Date(site.last_synced_at.replace(" ", "T") + "Z").toLocaleString()}</span>}</div>
                    <span className={site.verification_status === "verified" ? "site-badge site-badge-verified" : "site-badge"}><span/> {site.verification_status}</span>
                  </div>
                  {site.verification_status !== "verified" && (
                    <div className="ownership-panel">
                      <div className="ownership-heading"><ShieldCheck size={15}/><strong>Verify website ownership</strong></div>
                      <p>Add this DNS TXT record to your domain's DNS settings. WebScope will only check the TXT record; it will not fetch or change your website.</p>
                      {site.verification_token ? (
                        <div className="dns-records">
                          <div className="dns-record">
                            <div><label>TXT record name</label><code>_webscope-verify.{site.hostname}</code></div>
                            <button className="icon-button" onClick={() => void copyText(`_webscope-verify.${site.hostname}`)} aria-label="Copy TXT record name">Copy</button>
                          </div>
                          <div className="dns-record">
                            <div><label>TXT record value</label><code>webscope-verification={site.verification_token}</code></div>
                            <button className="icon-button" onClick={() => void copyText(`webscope-verification=${site.verification_token}`)} aria-label="Copy TXT record value">Copy</button>
                          </div>
                          <button className="primary-small" disabled={busySiteId === site.id} onClick={() => void verifySiteOwnership(site.id)}>
                            {busySiteId === site.id ? <LoaderCircle className="spin" size={13}/> : <ShieldCheck size={13}/>} Verify DNS record
                          </button>
                        </div>
                      ) : (
                        <button className="primary-small" disabled={busySiteId === site.id || !["owner", "admin"].includes(selectedWorkspace?.role ?? "")} onClick={() => void generateVerificationToken(site.id)}>
                          {busySiteId === site.id ? <LoaderCircle className="spin" size={13}/> : <Plus size={13}/>} Generate DNS challenge
                        </button>
                      )}
                    </div>
                  )}
                  <CrawlPanel
                    workspaceId={selectedWorkspaceId}
                    site={site}
                    canManage={["owner", "admin", "analyst"].includes(selectedWorkspace?.role ?? "")}
                  />
                  <div className="site-integrations">
                    {site.gsc_property ? (
                      <>
                        <span className="gsc-connected"><CheckCircle2 size={13}/> Search Console · {site.gsc_property}</span>
                        {selectedWorkspace?.role !== "viewer" && <button className="text-link" onClick={() => void loadGscProperties(site.id)}>Change property</button>}
                        {selectedWorkspace?.role !== "viewer" && <button className="text-link" disabled={loadingReportFor === site.id} onClick={() => void loadQueryReport(site.id)}>
                          {loadingReportFor === site.id ? <LoaderCircle className="spin" size={13}/> : <Activity size={13}/>} Sync & save report
                        </button>}
                        <button className="text-link" disabled={loadingHistoryFor === site.id} onClick={() => void loadSyncHistory(site.id)}>
                          {loadingHistoryFor === site.id ? <LoaderCircle className="spin" size={13}/> : <Search size={13}/>} Saved reports
                        </button>
                      </>
                    ) : site.gsc_status === "connected" ? (
                      <>
                        <span className="gsc-pending"><CheckCircle2 size={13}/> Google account connected</span>
                        {selectedWorkspace?.role !== "viewer" && <button className="primary-small" disabled={loadingPropertiesFor === site.id} onClick={() => void loadGscProperties(site.id)}>
                          {loadingPropertiesFor === site.id ? <LoaderCircle className="spin" size={13}/> : <Search size={13}/>} Choose property
                        </button>}
                      </>
                    ) : selectedWorkspace?.role !== "viewer" ? (
                      <button className="text-link" disabled={busySiteId === site.id} onClick={() => void connectSearchConsole(site.id)}>
                        {busySiteId === site.id ? <LoaderCircle className="spin" size={13}/> : <Plus size={13}/>} Connect Search Console
                      </button>
                    ) : <span className="site-muted">Search Console not connected</span>}
                  </div>
                  {queryReports[site.id] && (
                    <div className="gsc-report">
                      <div className="gsc-report-heading">
                        <div><strong>Search queries · Saved snapshot</strong><span>{queryReports[site.id].start_date} — {queryReports[site.id].end_date} · Google-reported data · {queryReports[site.id].sync_run.row_count} rows saved</span></div>
                        <button className="icon-button" onClick={() => setQueryReports((current) => { const next = { ...current }; delete next[site.id]; return next; })} aria-label="Close query report"><X size={14}/></button>
                      </div>
                      <p className="gsc-delay-note">Recent Search Console data can be delayed or incomplete. This report excludes the latest three calendar days.</p>
                      {queryReports[site.id].rows.length === 0 ? <p className="site-muted">No query rows were returned for this date range.</p> : (
                        <div className="gsc-table-wrap"><table className="gsc-table">
                          <thead><tr><th>Query</th><th>Clicks</th><th>Impressions</th><th>CTR</th><th>Position</th></tr></thead>
                          <tbody>{queryReports[site.id].rows.slice(0, 10).map((row, index) => (
                            <tr key={`${row.keys?.[0] ?? "query"}-${index}`}><td>{row.keys?.[0] ?? "—"}</td><td>{Math.round(row.clicks ?? 0).toLocaleString()}</td><td>{Math.round(row.impressions ?? 0).toLocaleString()}</td><td>{((row.ctr ?? 0) * 100).toFixed(1)}%</td><td>{(row.position ?? 0).toFixed(1)}</td></tr>
                          ))}</tbody>
                        </table></div>
                      )}
                    </div>
                  )}
                      {syncHistory[site.id] && syncHistory[site.id].length > 0 && (
                        <div className="sync-history">
                          <strong>Recent sync history</strong>
                          {syncHistory[site.id].slice(0, 5).map((run) => (
                            <div className="sync-history-row" key={run.id}>
                              <span>{run.dimension} · {run.start_date} to {run.end_date} · {run.row_count} rows · {run.status}</span>
                              {run.status === "completed" && <button className="text-link" disabled={loadingReportFor === site.id} onClick={() => void viewSavedSnapshot(site.id, run.id)}>View saved report</button>}
                            </div>
                          ))}
                        </div>
                      )}
                  {gscProperties[site.id] && gscProperties[site.id].length > 0 && (
                    <div className="property-picker">
                      <label htmlFor={`gsc-property-${site.id}`}>Choose an accessible Search Console property</label>
                      <select
                        id={`gsc-property-${site.id}`}
                        value={gscSelections[site.id] ?? ""}
                        onChange={(event) => setGscSelections((current) => ({ ...current, [site.id]: event.target.value }))}
                      >
                        {gscProperties[site.id].map((property) => (
                          <option key={property.site_url} value={property.site_url}>{property.site_url} · {property.permission_level}</option>
                        ))}
                      </select>
                      <button className="primary-small" disabled={busySiteId === site.id} onClick={() => void saveGscProperty(site.id)}>
                        {busySiteId === site.id ? <LoaderCircle className="spin" size={13}/> : <CheckCircle2 size={13}/>} Use this property
                      </button>
                    </div>
                  )}
                </article>
              ))
            }
          </div>
        )}

        <section className="audit-lab" id="technical-audit">
          <div className="audit-lab-header">
            <div>
              <span className="eyebrow">TECHNICAL SEO · LOCAL SNAPSHOT</span>
              <h2>Inspect an HTML page</h2>
              <p>Analyze an exported HTML file in this browser. The file is not uploaded and no request is sent to the website.</p>
            </div>
            <div className="audit-lab-icon"><FileText size={20}/></div>
          </div>
          <div className="audit-input-grid">
            <div className="form-field">
              <label htmlFor="audit-page-url">Page URL represented by the file</label>
              <input id="audit-page-url" type="url" value={auditPageUrl} onChange={(event) => setAuditPageUrl(event.target.value)} placeholder="https://example.com/page" maxLength={2048}/>
            </div>
            <label className="audit-file-picker" htmlFor="audit-html-file">
              <input id="audit-html-file" type="file" accept=".html,.htm,text/html" disabled={auditFileBusy} onChange={(event) => { void analyzeLocalHtmlFile(event.target.files?.[0]); event.currentTarget.value = ""; }}/>
              {auditFileBusy ? <LoaderCircle className="spin" size={17}/> : <Upload size={17}/>}
              <span>{auditFileBusy ? "Analyzing file…" : "Choose HTML file"}</span>
            </label>
          </div>
          <p className="audit-privacy-note"><ShieldCheck size={13}/> Browser-only analysis · Maximum 512 KiB · No live crawling · No website changes</p>
          {auditFileName && (
            <div className="audit-result">
              <div className="audit-result-summary">
                <div><strong>{auditFileName}</strong><span>{auditFindings.length} finding(s) · analyzed locally</span></div>
                <span className={auditFindings.length === 0 ? "audit-clean" : "audit-count"}>{auditFindings.length === 0 ? "No detected issues" : `${auditFindings.length} findings`}</span>
              </div>
              {auditFindings.length === 0 ? (
                <div className="audit-empty"><CheckCircle2 size={17}/> No issues were detected by the current rules. This is not a guarantee of full SEO or rich-result eligibility.</div>
              ) : (
                <div className="audit-findings">
                  {auditFindings.map((finding) => (
                    <article className="audit-finding" key={finding.ruleId}>
                      <div className="audit-finding-top">
                        <strong>{finding.title}</strong>
                        <span className={`severity severity-${finding.severity}`}>{finding.severity}</span>
                      </div>
                      <p>{finding.recommendation}</p>
                      <code>{finding.ruleId}</code>
                    </article>
                  ))}
                </div>
              )}
              {answerReadiness && (
                <div className="answer-readiness">
                  <div className="answer-readiness-heading">
                    <div><strong>Answer readiness & entity evidence</strong><span>Deterministic page evidence · not a GEO ranking or citation prediction</span></div>
                    <span>{answerReadiness.signals.filter((signal) => signal.status === "observed").length}/{answerReadiness.signals.length} observed</span>
                  </div>
                  {answerReadiness.structured_types.length > 0 && <p className="entity-tags">Structured types: {answerReadiness.structured_types.join(" · ")}</p>}
                  {answerReadiness.named_entities.length > 0 && <p className="entity-tags">Named entities: {answerReadiness.named_entities.join(" · ")}</p>}
                  <div className="answer-signal-grid">
                    {answerReadiness.signals.map((signal) => (
                      <div className="answer-signal" key={signal.key}>
                        <span className={`answer-status answer-status-${signal.status}`}>{signal.status.replace("_", " ")}</span>
                        <strong>{signal.label}</strong>
                        <small>{signal.evidence}</small>
                        <p>{signal.interpretation}</p>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </section>

        <section className="section-head modules-head" id="modules"><div><span className="eyebrow">INTELLIGENCE SUITE</span><h2>Explore the modules</h2><p>Focused tools that work together, not ten always-on servers.</p></div><span className="module-count">10 MODULES</span></section>
        <div className="module-grid">{modules.map(({name,detail,icon:Icon,status}) => <article className="module-card" key={name}><div className="module-icon"><Icon size={19}/></div><span className="module-state">{status}</span><h3>{name}</h3><p>{detail}</p><ArrowUpRight className="card-arrow" size={17}/></article>)}</div>

        <ResearchWorkbench
          workspaceId={selectedWorkspaceId}
          sites={sites}
          role={selectedWorkspace?.role}
        />

        <WorkspaceGovernance
          workspaceId={selectedWorkspaceId}
          role={selectedWorkspace?.role}
        />

        <footer><span>WEBSCOPE AI <span className="muted">· multi-site SEO workspace</span></span><span><ShieldCheck size={14}/> Public-web data only · No website writes</span></footer>
      </section>
    </main>
  );
}
