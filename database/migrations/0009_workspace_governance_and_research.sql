PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS workspace_invitations (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  email_normalized TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin', 'analyst', 'viewer')),
  token_hash TEXT NOT NULL UNIQUE,
  created_by TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  expires_at TEXT NOT NULL,
  accepted_at TEXT,
  accepted_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  revoked_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_workspace_invites_workspace
  ON workspace_invitations(workspace_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_workspace_invites_email
  ON workspace_invitations(email_normalized, expires_at);

CREATE TABLE IF NOT EXISTS security_audit_events (
  id TEXT PRIMARY KEY,
  workspace_id TEXT REFERENCES workspaces(id) ON DELETE SET NULL,
  actor_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  resource_type TEXT NOT NULL,
  resource_id TEXT,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_security_audit_workspace_created
  ON security_audit_events(workspace_id, created_at DESC);

CREATE TABLE IF NOT EXISTS visibility_prompt_sets (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  language TEXT NOT NULL DEFAULT 'en',
  locale TEXT NOT NULL DEFAULT 'en-US',
  created_by TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (workspace_id, site_id, name)
);

CREATE TABLE IF NOT EXISTS visibility_prompt_items (
  id TEXT PRIMARY KEY,
  prompt_set_id TEXT NOT NULL REFERENCES visibility_prompt_sets(id) ON DELETE CASCADE,
  sort_order INTEGER NOT NULL,
  prompt_text TEXT NOT NULL,
  intent TEXT NOT NULL DEFAULT 'discovery',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (prompt_set_id, sort_order)
);

ALTER TABLE visibility_observations
  ADD COLUMN prompt_set_id TEXT REFERENCES visibility_prompt_sets(id) ON DELETE SET NULL;
ALTER TABLE visibility_observations
  ADD COLUMN prompt_item_id TEXT REFERENCES visibility_prompt_items(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_visibility_prompt_set_site
  ON visibility_prompt_sets(workspace_id, site_id, created_at DESC);

CREATE TABLE IF NOT EXISTS keyword_gsc_metrics (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  keyword_observation_id TEXT NOT NULL REFERENCES keyword_observations(id) ON DELETE CASCADE,
  sync_run_id TEXT NOT NULL REFERENCES gsc_sync_runs(id) ON DELETE CASCADE,
  clicks REAL NOT NULL DEFAULT 0,
  impressions REAL NOT NULL DEFAULT 0,
  ctr REAL NOT NULL DEFAULT 0,
  average_position REAL NOT NULL DEFAULT 0,
  collected_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (keyword_observation_id, sync_run_id)
);

CREATE INDEX IF NOT EXISTS idx_keyword_gsc_metrics_site
  ON keyword_gsc_metrics(workspace_id, site_id, collected_at DESC);
