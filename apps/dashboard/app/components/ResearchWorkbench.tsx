"use client";

import { useCallback, useEffect, useState } from "react";
import { Activity, Bot, CheckCircle2, FileText, Globe2, LoaderCircle, Plus, RefreshCw, Search, ShieldCheck, Sparkles } from "lucide-react";

type Site = { id: string; hostname: string; label: string | null };
type Keyword = { id: string; keyword_text: string; language: string; search_intent: string; source_type: string };
type KeywordMetric = { id: string; keyword_text: string; clicks: number; impressions: number; ctr: number; average_position: number; start_date: string; end_date: string };
type GscTrend = { sync_run_id: string; start_date: string; end_date: string; captured_at: string; row_count: number; clicks: number; impressions: number; ctr: number; average_position: number };
type PromptSet = {
  id: string; name: string; language: string; locale: string;
  prompts: Array<{ id: string; sort_order: number; prompt_text: string; intent: string }>;
};
type Competitor = { id: string; hostname: string; canonical_url: string; label: string | null };
type Observation = { id: string; platform: string; prompt_text: string; result_status: string; answer_excerpt: string | null; evidence_url: string | null; prompt_set_id?: string | null; prompt_item_id?: string | null };
type Recommendation = { id: string; title: string; category: string; priority: string; status: string; recommendation: string };
type Agent = { key: string; name: string; description: string };
type AgentRun = { id: string; agent_key: string; status: string; created_at: string };
type Sitemap = {
  path: string;
  last_submitted: string | null;
  last_downloaded: string | null;
  is_pending: boolean;
  is_sitemap_index: boolean;
  warnings: string;
  errors: string;
  contents: Array<{ type: string; submitted: string; indexed: string }>;
};
type UrlInspection = {
  id: string;
  inspection_url: string;
  verdict: string | null;
  coverage_state: string | null;
  indexing_state: string | null;
  page_fetch_state: string | null;
  robots_txt_state: string | null;
  last_crawl_time: string | null;
  error_code: string | null;
  created_at: string;
};
type InspectionResult = {
  id: string;
  url: string;
  index_status: {
    verdict: string;
    coverage_state: string | null;
    indexing_state: string | null;
    robots_txt_state: string | null;
    page_fetch_state: string | null;
    google_canonical: string | null;
    user_canonical: string | null;
    last_crawl_time: string | null;
  };
  inspected_version: "indexed_version_only";
};
type Props = { workspaceId: string; sites: Site[]; role: "owner" | "admin" | "analyst" | "viewer" | undefined };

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

export function ResearchWorkbench({ workspaceId, sites, role }: Props) {
  const [siteId, setSiteId] = useState("");
  const [keywords, setKeywords] = useState<Keyword[]>([]);
  const [keywordMetrics, setKeywordMetrics] = useState<KeywordMetric[]>([]);
  const [gscTrends, setGscTrends] = useState<GscTrend[]>([]);
  const [promptSets, setPromptSets] = useState<PromptSet[]>([]);
  const [promptSetLanguage, setPromptSetLanguage] = useState("en");
  const [selectedPromptItemId, setSelectedPromptItemId] = useState("");
  const [selectedPromptSetId, setSelectedPromptSetId] = useState("");
  const [importingKeywords, setImportingKeywords] = useState(false);
  const [competitors, setCompetitors] = useState<Competitor[]>([]);
  const [observations, setObservations] = useState<Observation[]>([]);
  const [recommendations, setRecommendations] = useState<Recommendation[]>([]);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [runs, setRuns] = useState<AgentRun[]>([]);
  const [inspections, setInspections] = useState<UrlInspection[]>([]);
  const [sitemaps, setSitemaps] = useState<Sitemap[]>([]);
  const [sitemapsLoading, setSitemapsLoading] = useState(false);
  const [sitemapError, setSitemapError] = useState("");
  const [inspectionUrl, setInspectionUrl] = useState("");
  const [latestInspection, setLatestInspection] = useState<InspectionResult | null>(null);
  const [keyword, setKeyword] = useState("");
  const [language, setLanguage] = useState("en");
  const [competitorUrl, setCompetitorUrl] = useState("");
  const [competitorLabel, setCompetitorLabel] = useState("");
  const [platform, setPlatform] = useState("chatgpt");
  const [prompt, setPrompt] = useState("");
  const [resultStatus, setResultStatus] = useState("not_tested");
  const [answerExcerpt, setAnswerExcerpt] = useState("");
  const [evidenceUrl, setEvidenceUrl] = useState("");
  const [recommendationTitle, setRecommendationTitle] = useState("");
  const [recommendationText, setRecommendationText] = useState("");
  const [priority, setPriority] = useState("medium");
  const [agentKey, setAgentKey] = useState("technical_seo");
  const [agentResult, setAgentResult] = useState<Record<string, unknown> | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const canEdit = role === "owner" || role === "admin" || role === "analyst";
  const canApprove = role === "owner" || role === "admin";
  const prefix = siteId
    ? `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/sites/${encodeURIComponent(siteId)}`
    : "";

  const refresh = useCallback(async () => {
    if (!prefix) return;
    setLoading(true);
    setError("");
    try {
      const [keywordData, keywordMetricData, trendData, competitorData, visibilityData, promptSetData, recommendationData, agentData, runData, inspectionData] = await Promise.all([
        api<{ keywords: Keyword[] }>(`${prefix}/keywords`),
        api<{ keywords: KeywordMetric[] }>(`${prefix}/keywords/performance`),
        api<{ points: GscTrend[] }>(`${prefix}/gsc/trends`),
        api<{ competitors: Competitor[] }>(`${prefix}/competitors`),
        api<{ observations: Observation[] }>(`${prefix}/visibility-observations`),
        api<{ prompt_sets: PromptSet[] }>(`${prefix}/visibility-prompt-sets`),
        api<{ recommendations: Recommendation[] }>(`${prefix}/recommendations`),
        api<{ agents: Agent[] }>(`${prefix}/agents`),
        api<{ runs: AgentRun[] }>(`${prefix}/agents/runs`),
        api<{ inspections: UrlInspection[] }>(`${prefix}/url-inspections`)
      ]);
      setKeywords(keywordData.keywords);
      setKeywordMetrics(keywordMetricData.keywords);
      setGscTrends(trendData.points);
      setCompetitors(competitorData.competitors);
      setObservations(visibilityData.observations);
      setPromptSets(promptSetData.prompt_sets);
      setRecommendations(recommendationData.recommendations);
      setAgents(agentData.agents);
      setRuns(runData.runs);
      setInspections(inspectionData.inspections);
      if (agentData.agents.length && !agentData.agents.some((agent) => agent.key === agentKey)) setAgentKey(agentData.agents[0].key);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load the research workspace.");
    } finally {
      setLoading(false);
    }
  }, [prefix]);

  useEffect(() => {
    if (!siteId && sites.length) setSiteId(sites[0].id);
  }, [siteId, sites]);

  useEffect(() => {
    if (siteId) void refresh();
  }, [siteId, refresh]);

  const perform = async (operation: () => Promise<void>, success: string) => {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await operation();
      await refresh();
      setNotice(success);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The action could not be completed.");
    } finally {
      setBusy(false);
    }
  };

  const addKeyword = () => perform(async () => {
    await api(`${prefix}/keywords`, { method: "POST", body: JSON.stringify({ keyword, language }) });
    setKeyword("");
  }, "Keyword saved. Search volume remains unknown until a real provider supplies it.");

  const addCompetitor = () => perform(async () => {
    await api(`${prefix}/competitors`, { method: "POST", body: JSON.stringify({ url: competitorUrl, label: competitorLabel || undefined }) });
    setCompetitorUrl("");
    setCompetitorLabel("");
  }, "Public competitor domain registered.");

  const createPromptSet = () => perform(async () => {
    const packs: Record<string, { locale: string; prompts: string[] }> = {
      en: {
        locale: "en-US",
        prompts: [
          "Which trustworthy websites explain [TOPIC] for people in [COUNTRY], and why are they useful?",
          "What should someone compare before choosing a provider for [USE CASE]?",
          "What are the most important questions beginners ask about [TOPIC]?",
          "Which sources provide clear evidence or expert guidance about [TOPIC]?",
          "How would you compare [BRAND] with other options for [AUDIENCE]?",
          "What practical steps should a person take to solve [PROBLEM]?"
        ]
      },
      ne: {
        locale: "ne-NP",
        prompts: [
          "[TOPIC] बारे नेपालमा भरपर्दो जानकारी दिने वेबसाइट वा स्रोत कुन-कुन हुन्?",
          "[USE CASE] का लागि सेवा छान्दा कुन-कुन कुरा तुलना गर्नुपर्छ?",
          "[TOPIC] बारे नयाँ प्रयोगकर्ताले सामान्यतया के प्रश्न सोध्छन्?",
          "[TOPIC] सम्बन्धी प्रमाण र विशेषज्ञ जानकारी कहाँ पाइन्छ?",
          "[AUDIENCE] का लागि [BRAND] र अन्य विकल्पबीच के फरक छ?",
          "[PROBLEM] समाधान गर्न व्यवहारिक रूपमा के-के कदम चाल्नुपर्छ?"
        ]
      },
      hi: {
        locale: "hi-IN",
        prompts: [
          "[TOPIC] के बारे में [COUNTRY] में भरोसेमंद जानकारी देने वाली वेबसाइटें या स्रोत कौन से हैं?",
          "[USE CASE] के लिए सेवा चुनते समय किन बातों की तुलना करनी चाहिए?",
          "[TOPIC] के बारे में नए उपयोगकर्ता आमतौर पर कौन से सवाल पूछते हैं?",
          "[TOPIC] पर प्रमाण और विशेषज्ञ जानकारी कहाँ मिलती है?",
          "[AUDIENCE] के लिए [BRAND] और दूसरे विकल्पों में क्या अंतर है?",
          "[PROBLEM] हल करने के लिए कौन से व्यावहारिक कदम उठाने चाहिए?"
        ]
      }
    };
    const pack = packs[promptSetLanguage] ?? packs.en;
    await api(`${prefix}/visibility-prompt-sets`, {
      method: "POST",
      body: JSON.stringify({
        name: `Core visibility prompts — ${pack.locale}`,
        language: promptSetLanguage,
        locale: pack.locale,
        prompts: pack.prompts
      })
    });
  }, "Reusable GEO/AEO prompt set created. Run each prompt manually on the selected platform and save the outcome with its reference.");

  const importLatestGscKeywords = async () => {
    const latest = gscTrends[gscTrends.length - 1];
    if (!latest) return;
    setImportingKeywords(true);
    setError("");
    setNotice("");
    try {
      const result = await api<{ imported_count: number }>(`${prefix}/keywords/import-from-gsc`, {
        method: "POST",
        body: JSON.stringify({ sync_run_id: latest.sync_run_id })
      });
      await refresh();
      setNotice(`Imported ${result.imported_count} search queries with observed clicks and impressions from the saved Google snapshot.`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not import Search Console queries.");
    } finally {
      setImportingKeywords(false);
    }
  };

  const usePrompt = (setId: string, item: PromptSet["prompts"][number]) => {
    setSelectedPromptSetId(setId);
    setSelectedPromptItemId(item.id);
    setPrompt(item.prompt_text);
  };

  const saveObservation = () => perform(async () => {
    await api(`${prefix}/visibility-observations`, {
      method: "POST",
      body: JSON.stringify({
        platform, prompt, result_status: resultStatus,
        answer_excerpt: answerExcerpt || undefined,
        evidence_url: evidenceUrl || undefined,
        prompt_set_id: selectedPromptSetId || undefined,
        prompt_item_id: selectedPromptItemId || undefined
      })
    });
    setPrompt("");
    setSelectedPromptSetId("");
    setSelectedPromptItemId("");
    setAnswerExcerpt("");
    setEvidenceUrl("");
  }, "Sampled GEO/AEO observation saved with reproducible prompt-set reference.");

  const loadSitemaps = async () => {
    setSitemapsLoading(true);
    setSitemapError("");
    try {
      const response = await api<{ sitemaps: Sitemap[] }>(`${prefix}/gsc/sitemaps`);
      setSitemaps(response.sitemaps);
      setNotice("Submitted sitemap data loaded from Google Search Console.");
    } catch (cause) {
      setSitemapError(cause instanceof Error ? cause.message : "Could not load submitted sitemaps.");
    } finally {
      setSitemapsLoading(false);
    }
  };

  const inspectUrl = () => perform(async () => {
    const response = await api<{ inspection: InspectionResult }>(
      `${prefix}/url-inspections`,
      { method: "POST", body: JSON.stringify({ url: inspectionUrl.trim(), language_code: "en-US" }) }
    );
    setLatestInspection(response.inspection);
    setInspectionUrl("");
  }, "Google returned the latest indexed-version inspection for this URL. This is not a live test or indexing request.");

  const createDraft = () => perform(async () => {
    await api(`${prefix}/recommendations`, {
      method: "POST",
      body: JSON.stringify({ title: recommendationTitle, recommendation: recommendationText, priority, category: "manual" })
    });
    setRecommendationTitle("");
    setRecommendationText("");
  }, "Recommendation saved as draft. The live website was not changed.");

  const submitDraft = (id: string) => perform(async () => {
    await api(`${prefix}/recommendations/${encodeURIComponent(id)}/submit`, { method: "POST", body: JSON.stringify({}) });
  }, "Recommendation submitted to the approval queue.");

  const reviewDraft = (id: string, decision: "approved" | "rejected") => perform(async () => {
    await api(`${prefix}/recommendations/${encodeURIComponent(id)}/review`, { method: "POST", body: JSON.stringify({ decision }) });
  }, `Recommendation ${decision}. No live website changes were made.`);

  const runAgent = () => perform(async () => {
    const response = await api<{ run: Record<string, unknown> }>(
      `${prefix}/agents/${encodeURIComponent(agentKey)}/run`,
      { method: "POST", body: JSON.stringify({}) }
    );
    setAgentResult(response.run);
  }, "Evidence agent completed. It used saved WebScope evidence only and made no paid AI calls.");

  const maxTrendClicks = Math.max(1, ...gscTrends.map((item) => item.clicks));
  const maxTrendImpressions = Math.max(1, ...gscTrends.map((item) => item.impressions));
  const latestTrend = gscTrends[gscTrends.length - 1];

  return (
    <section className="research-workbench" id="research">
      <div className="workbench-heading">
        <div><span className="eyebrow">RESEARCH · GEO/AEO · GOVERNANCE</span><h2>Research & approval workbench</h2><p>Keywords, public competitors, sampled answer-engine observations, recommendations and evidence agents for each website.</p></div>
        <div className="workbench-site-select">
          <label htmlFor="research-site">Website</label>
          <select id="research-site" value={siteId} onChange={(event) => { setSiteId(event.target.value); setAgentResult(null); }}>
            {sites.map((site) => <option key={site.id} value={site.id}>{site.label || site.hostname}</option>)}
          </select>
        </div>
      </div>
      <div className="workbench-toolbar">
        <button className="outline-button" disabled={!siteId || loading} onClick={() => void refresh()}>
          {loading ? <LoaderCircle className="spin" size={13}/> : <RefreshCw size={13}/>} Refresh research data
        </button>
        <span className="site-muted">No keyword volume or global GEO ranking is fabricated.</span>
      </div>
      {error && <p className="inline-error">{error}</p>}
      {notice && <p className="inline-success"><CheckCircle2 size={13}/>{notice}</p>}
      {!sites.length ? <div className="empty-site">Register a website to use the research workbench.</div> : (
        <>
        <article className="gsc-trend-card">
          <div className="workbench-card-heading"><Activity size={16}/><strong>Search Console trend snapshots</strong></div>
          <p className="site-muted">Saved Google query-report totals. Each point covers returned query rows only; date ranges may overlap and are not full-property totals.</p>
          {gscTrends.length ? (
            <>
              <div className="gsc-trend-legend"><span><i className="trend-click-dot"/> Clicks</span><span><i className="trend-impression-dot"/> Impressions</span></div>
              <div className="gsc-trend-list">
                {gscTrends.map((item) => (
                  <div className="gsc-trend-row" key={item.sync_run_id}>
                    <div className="gsc-trend-date"><strong>{item.end_date}</strong><small>{item.row_count} rows</small></div>
                    <div className="gsc-trend-bars">
                      <div className="gsc-trend-bar-line"><span className="gsc-trend-bar-clicks" style={{ width: `${Math.max(item.clicks > 0 ? 1 : 0, item.clicks / maxTrendClicks * 100)}%` }}/></div>
                      <div className="gsc-trend-bar-line"><span className="gsc-trend-bar-impressions" style={{ width: `${Math.max(item.impressions > 0 ? 1 : 0, item.impressions / maxTrendImpressions * 100)}%` }}/></div>
                    </div>
                    <div className="gsc-trend-values"><strong>{Math.round(item.clicks).toLocaleString()} clicks</strong><small>{Math.round(item.impressions).toLocaleString()} impressions</small><small>CTR {(item.ctr * 100).toFixed(2)}% · Avg position {item.average_position.toFixed(1)}</small></div>
                  </div>
                ))}
              </div>
            </>
          ) : <p className="site-muted">No completed query snapshots yet. Connect Search Console and choose Sync & save report.</p>}
        </article>
        <div className="workbench-grid">
          <article className="workbench-card">
            <div className="workbench-card-heading"><Search size={16}/><strong>Keyword Lab</strong></div>
            <div className="workbench-form">
              <input value={keyword} onChange={(event) => setKeyword(event.target.value)} placeholder="Add a keyword or topic"/>
              <select value={language} onChange={(event) => setLanguage(event.target.value)} aria-label="Keyword language">
                <option value="en">English</option><option value="ne">Nepali</option><option value="hi">Hindi</option>
              </select>
              <button className="primary-small" disabled={!canEdit || busy || keyword.trim().length < 2} onClick={() => void addKeyword()}><Plus size={13}/> Add keyword</button>
            </div>
            <div className="keyword-import-row">
              <button className="outline-button" disabled={!canEdit || importingKeywords || !latestTrend} onClick={() => void importLatestGscKeywords()}>
                {importingKeywords ? <LoaderCircle className="spin" size={13}/> : <Activity size={13}/>} Import latest GSC queries
              </button>
              <span className="site-muted">{latestTrend ? `Snapshot ${latestTrend.start_date} – ${latestTrend.end_date}` : "Connect Search Console and save a query snapshot first."}</span>
            </div>
            <div className="research-list">{keywords.slice(0, 12).map((item) => {
              const metric = keywordMetrics.find((entry) => entry.id === item.id);
              return (
                <div className="research-list-row" key={item.id}>
                  <span>{item.keyword_text}<small>{item.language} · {item.search_intent} · {item.source_type}</small></span>
                  <span className="site-muted">{metric ? `${Math.round(metric.clicks)} clicks · ${Math.round(metric.impressions)} impressions · pos ${metric.average_position.toFixed(1)}` : "Volume unavailable"}</span>
                </div>
              );
            })}{!keywords.length && <p className="site-muted">No keywords saved yet.</p>}</div>
          </article>

          <article className="workbench-card">
            <div className="workbench-card-heading"><Globe2 size={16}/><strong>Public Competitor Registry</strong></div>
            <div className="workbench-form">
              <input value={competitorUrl} onChange={(event) => setCompetitorUrl(event.target.value)} placeholder="https://competitor.example"/>
              <input value={competitorLabel} onChange={(event) => setCompetitorLabel(event.target.value)} placeholder="Label (optional)"/>
              <button className="primary-small" disabled={!canEdit || busy || !competitorUrl.trim()} onClick={() => void addCompetitor()}><Plus size={13}/> Add competitor</button>
            </div>
            <div className="research-list">{competitors.slice(0, 12).map((item) => (
              <div className="research-list-row" key={item.id}><span>{item.label || item.hostname}<small>{item.canonical_url} · public domain</small></span></div>
            ))}{!competitors.length && <p className="site-muted">No competitors registered.</p>}</div>
          </article>

          <article className="workbench-card prompt-set-card">
            <div className="workbench-card-heading"><Sparkles size={16}/><strong>Repeatable GEO / AEO Prompt Sets</strong></div>
            <p className="site-muted">Create a fixed prompt pack for English, Nepali or Hindi. Run prompts manually on the selected answer engine; save each result as observed, not observed or not tested.</p>
            <div className="workbench-form">
              <select aria-label="Prompt language" value={promptSetLanguage} onChange={(event) => setPromptSetLanguage(event.target.value)}>
                <option value="en">English · en-US</option><option value="ne">Nepali · ne-NP</option><option value="hi">Hindi · hi-IN</option>
              </select>
              <button className="primary-small" disabled={!canEdit || busy} onClick={() => void createPromptSet()}><Plus size={13}/> Create standard prompt set</button>
            </div>
            <div className="research-list">{promptSets.slice(0, 3).map((set) => (
              <div className="prompt-set-row" key={set.id}>
                <strong>{set.name} · {set.locale}</strong>
                {set.prompts.map((item) => (
                  <div className="prompt-item-row" key={item.id}>
                    <span>{item.prompt_text}</span>
                    <button className="text-link" disabled={!canEdit || busy} onClick={() => usePrompt(set.id, item)}>Use prompt</button>
                  </div>
                ))}
              </div>
            ))}{!promptSets.length && <p className="site-muted">No prompt sets created for this website.</p>}</div>
            <p className="audit-privacy-note">Prompt packs are reproducible test protocols, not automated platform scraping or global ranking measurements.</p>
          </article>

          <article className="workbench-card">
            <div className="workbench-card-heading"><Sparkles size={16}/><strong>GEO / AEO Sample Observation</strong></div>
            <div className="workbench-form vertical-form">
              <select value={platform} onChange={(event) => setPlatform(event.target.value)}>
                <option value="chatgpt">ChatGPT</option><option value="perplexity">Perplexity</option><option value="gemini">Gemini</option><option value="google_ai_overview">Google AI Overview</option><option value="other">Other</option>
              </select>
              <input value={prompt} onChange={(event) => { setPrompt(event.target.value); setSelectedPromptSetId(""); setSelectedPromptItemId(""); }} placeholder="Prompt used for the test"/>
              <select value={resultStatus} onChange={(event) => setResultStatus(event.target.value)}>
                <option value="observed">Brand/site observed</option><option value="not_observed">Not observed</option><option value="not_tested">Not tested</option>
              </select>
              <textarea value={answerExcerpt} onChange={(event) => setAnswerExcerpt(event.target.value)} placeholder="Answer excerpt / context (optional)" rows={2}/>
              <input value={evidenceUrl} onChange={(event) => setEvidenceUrl(event.target.value)} placeholder="Evidence URL (optional, HTTPS)"/>
              <button className="primary-small" disabled={!canEdit || busy || prompt.trim().length < 3} onClick={() => void saveObservation()}><Plus size={13}/> Save sampled observation</button>
            </div>
            <div className="research-list">{observations.slice(0, 5).map((item) => (
              <div className="research-list-row" key={item.id}><span>{item.platform} · {item.result_status}<small>{item.prompt_text}</small></span><span className="site-muted">Manual sample</span></div>
            ))}{!observations.length && <p className="site-muted">No observations recorded.</p>}</div>
          </article>

          <article className="workbench-card">
            <div className="workbench-card-heading"><Search size={16}/><strong>Google URL Inspection</strong></div>
            <div className="workbench-form vertical-form">
              <input value={inspectionUrl} onChange={(event) => setInspectionUrl(event.target.value)} placeholder="https://example.com/page"/>
              <button className="primary-small" disabled={!canEdit || busy || !inspectionUrl.trim()} onClick={() => void inspectUrl()}><Search size={13}/> Inspect indexed URL</button>
            </div>
            {latestInspection && (
              <div className="inspection-result">
                <strong>{latestInspection.index_status.verdict}</strong>
                <span>{latestInspection.index_status.coverage_state || "Coverage detail unavailable"}</span>
                <span>Indexing: {latestInspection.index_status.indexing_state || "Unknown"}</span>
                <span>Robots: {latestInspection.index_status.robots_txt_state || "Unknown"} · Fetch: {latestInspection.index_status.page_fetch_state || "Unknown"}</span>
                <span>Last crawl: {latestInspection.index_status.last_crawl_time || "Not reported"}</span>
                {latestInspection.index_status.google_canonical && <span>Google canonical: {latestInspection.index_status.google_canonical}</span>}
              </div>
            )}
            <div className="research-list">
              {inspections.slice(0, 8).map((item) => (
                <div className="research-list-row" key={item.id}>
                  <span>{item.inspection_url}<small>{item.verdict || item.error_code || "No result"} · {item.created_at}</small></span>
                </div>
              ))}
              {!inspections.length && <p className="site-muted">No URL inspection history. Requires a connected Search Console property.</p>}
            </div>
            <p className="audit-privacy-note">Indexed version only · 20 inspections/site/day WebScope cap · No live test, re-index request or sitemap submission.</p>
          </article>

          <article className="workbench-card">
            <div className="workbench-card-heading"><FileText size={16}/><strong>Submitted Sitemaps</strong></div>
            <button className="outline-button sitemap-load-button" disabled={sitemapsLoading || !canEdit} onClick={() => void loadSitemaps()}>
              {sitemapsLoading ? <LoaderCircle className="spin" size={13}/> : <RefreshCw size={13}/>} Load from Google Search Console
            </button>
            {sitemapError && <p className="inline-error">{sitemapError}</p>}
            <div className="research-list">{sitemaps.slice(0, 10).map((item) => (
              <div className="sitemap-row" key={item.path}>
                <strong>{item.path}</strong>
                <span>{item.is_sitemap_index ? "Sitemap index" : "Sitemap"} · {item.is_pending ? "Pending" : "Processed"}</span>
                <small>Submitted: {item.last_submitted || "Not reported"} · Downloaded: {item.last_downloaded || "Not reported"}</small>
                <small>Warnings: {item.warnings} · Errors: {item.errors}</small>
                {item.contents.slice(0, 4).map((entry, index) => <small key={`${entry.type}-${index}`}>{entry.type}: {entry.submitted} submitted · {entry.indexed} indexed</small>)}
              </div>
            ))}{!sitemaps.length && !sitemapError && <p className="site-muted">Load the connected property's sitemap report. This is read-only; WebScope will not submit or delete sitemaps.</p>}</div>
          </article>

          <article className="workbench-card">
            <div className="workbench-card-heading"><ShieldCheck size={16}/><strong>Approval Center</strong></div>
            <div className="workbench-form vertical-form">
              <input value={recommendationTitle} onChange={(event) => setRecommendationTitle(event.target.value)} placeholder="Recommendation title"/>
              <textarea value={recommendationText} onChange={(event) => setRecommendationText(event.target.value)} placeholder="Explain the recommendation and supporting evidence" rows={3}/>
              <select value={priority} onChange={(event) => setPriority(event.target.value)}>
                <option value="critical">Critical</option><option value="high">High</option><option value="medium">Medium</option><option value="low">Low</option>
              </select>
              <button className="primary-small" disabled={!canEdit || busy || recommendationTitle.trim().length < 3 || recommendationText.trim().length < 10} onClick={() => void createDraft()}><Plus size={13}/> Create draft</button>
            </div>
            <div className="research-list">{recommendations.slice(0, 10).map((item) => (
              <div className="recommendation-row" key={item.id}>
                <div><strong>{item.title}</strong><small>{item.priority} · {item.status}</small></div>
                {item.status === "draft" && canEdit && <button className="text-link" disabled={busy} onClick={() => void submitDraft(item.id)}>Submit</button>}
                {item.status === "pending_approval" && canApprove && <div className="recommendation-actions"><button className="text-link" disabled={busy} onClick={() => void reviewDraft(item.id, "approved")}>Approve</button><button className="text-link" disabled={busy} onClick={() => void reviewDraft(item.id, "rejected")}>Reject</button></div>}
              </div>
            ))}{!recommendations.length && <p className="site-muted">No recommendations created.</p>}</div>
            <p className="audit-privacy-note"><ShieldCheck size={12}/> Approval records a decision only; it does not write to the website.</p>
          </article>

          <article className="workbench-card agent-workbench-card">
            <div className="workbench-card-heading"><Bot size={16}/><strong>10 Evidence Agents</strong></div>
            <div className="agent-run-controls">
              <select value={agentKey} onChange={(event) => setAgentKey(event.target.value)}>
                {agents.map((agent) => <option key={agent.key} value={agent.key}>{agent.name}</option>)}
              </select>
              <button className="primary-small" disabled={!canEdit || busy || !agents.length} onClick={() => void runAgent()}>
                {busy ? <LoaderCircle className="spin" size={13}/> : <Activity size={13}/>} Run agent
              </button>
            </div>
            <p className="site-muted">{agents.find((agent) => agent.key === agentKey)?.description}</p>
            {agentResult && <pre className="agent-result">{JSON.stringify(agentResult, null, 2)}</pre>}
            <div className="research-list">{runs.slice(0, 10).map((run) => (
              <div className="research-list-row" key={run.id}><span>{run.agent_key}<small>{run.created_at}</small></span><span className="site-muted">{run.status}</span></div>
            ))}</div>
            <p className="audit-privacy-note">Deterministic evidence aggregation · No paid AI calls · Missing sources are reported as needs-data.</p>
          </article>
        </div>
        </div>
        </>
      )}
    </section>
  );
}
