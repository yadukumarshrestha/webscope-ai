PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS keyword_projects (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  language TEXT NOT NULL DEFAULT 'en',
  created_by TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (workspace_id, site_id, name)
);

CREATE TABLE IF NOT EXISTS keyword_observations (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES keyword_projects(id) ON DELETE CASCADE,
  keyword_text TEXT NOT NULL,
  keyword_normalized TEXT NOT NULL,
  language TEXT NOT NULL DEFAULT 'en',
  search_intent TEXT NOT NULL CHECK (search_intent IN ('informational', 'navigational', 'commercial', 'transactional', 'unknown')),
  source_type TEXT NOT NULL CHECK (source_type IN ('manual', 'search_console', 'provider')),
  source_ref TEXT,
  search_volume INTEGER,
  difficulty REAL,
  notes TEXT,
  collected_by TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  collected_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (project_id, keyword_normalized)
);

CREATE INDEX IF NOT EXISTS idx_keyword_observations_project
  ON keyword_observations(project_id, collected_at DESC);

CREATE TABLE IF NOT EXISTS competitors (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  hostname TEXT NOT NULL,
  canonical_url TEXT NOT NULL,
  label TEXT,
  added_by TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (site_id, hostname)
);

CREATE TABLE IF NOT EXISTS visibility_observations (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  platform TEXT NOT NULL CHECK (platform IN ('chatgpt', 'perplexity', 'gemini', 'google_ai_overview', 'other')),
  prompt_text TEXT NOT NULL,
  result_status TEXT NOT NULL CHECK (result_status IN ('observed', 'not_observed', 'not_tested')),
  answer_excerpt TEXT,
  cited_domains_json TEXT NOT NULL DEFAULT '[]',
  evidence_url TEXT,
  observation_method TEXT NOT NULL DEFAULT 'manual' CHECK (observation_method IN ('manual', 'provider')),
  sampled_at TEXT NOT NULL DEFAULT (datetime('now')),
  checked_by TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_visibility_site_sampled
  ON visibility_observations(site_id, sampled_at DESC);

CREATE TABLE IF NOT EXISTS recommendations (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  source_type TEXT NOT NULL,
  source_id TEXT,
  category TEXT NOT NULL,
  priority TEXT NOT NULL CHECK (priority IN ('critical', 'high', 'medium', 'low')),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'pending_approval', 'approved', 'rejected', 'archived')),
  title TEXT NOT NULL,
  evidence_json TEXT NOT NULL DEFAULT '{}',
  recommendation TEXT NOT NULL,
  proposed_patch_json TEXT,
  created_by TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  reviewed_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS approval_events (
  id TEXT PRIMARY KEY,
  recommendation_id TEXT NOT NULL REFERENCES recommendations(id) ON DELETE CASCADE,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  actor_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  decision TEXT NOT NULL CHECK (decision IN ('submitted', 'approved', 'rejected', 'reopened', 'archived')),
  comment TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_recommendations_workspace_status
  ON recommendations(workspace_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_approval_events_recommendation
  ON approval_events(recommendation_id, created_at DESC);

CREATE TABLE IF NOT EXISTS agent_runs (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  site_id TEXT REFERENCES sites(id) ON DELETE CASCADE,
  agent_key TEXT NOT NULL CHECK (agent_key IN (
    'gsc_intelligence', 'technical_seo', 'keyword_research', 'competitor_intelligence',
    'geo_intelligence', 'aeo', 'content_intelligence', 'indexing', 'browser_research', 'seo_strategy'
  )),
  status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'completed', 'needs_data', 'failed', 'cancelled')),
  input_json TEXT NOT NULL DEFAULT '{}',
  output_json TEXT,
  evidence_json TEXT NOT NULL DEFAULT '[]',
  error_code TEXT,
  created_by TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  started_at TEXT,
  completed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_agent_runs_workspace_created
  ON agent_runs(workspace_id, created_at DESC);
