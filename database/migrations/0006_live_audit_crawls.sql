PRAGMA foreign_keys = ON;

ALTER TABLE audit_runs ADD COLUMN workspace_id TEXT REFERENCES workspaces(id) ON DELETE CASCADE;
ALTER TABLE audit_runs ADD COLUMN provider TEXT;
ALTER TABLE audit_runs ADD COLUMN provider_job_id TEXT;
ALTER TABLE audit_runs ADD COLUMN started_by TEXT REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE audit_runs ADD COLUMN error_code TEXT;
ALTER TABLE audit_runs ADD COLUMN total_urls INTEGER NOT NULL DEFAULT 0;
ALTER TABLE audit_runs ADD COLUMN finished_urls INTEGER NOT NULL DEFAULT 0;
ALTER TABLE audit_runs ADD COLUMN robots_json TEXT;
ALTER TABLE audit_runs ADD COLUMN provider_seconds_used REAL;
ALTER TABLE audit_runs ADD COLUMN page_limit INTEGER NOT NULL DEFAULT 10;

CREATE TABLE IF NOT EXISTS audit_pages (
  id TEXT PRIMARY KEY,
  audit_run_id TEXT NOT NULL REFERENCES audit_runs(id) ON DELETE CASCADE,
  url TEXT NOT NULL,
  crawl_status TEXT NOT NULL CHECK (crawl_status IN ('completed', 'disallowed', 'skipped', 'errored', 'cancelled')),
  outcome TEXT,
  http_status INTEGER,
  title TEXT,
  description TEXT,
  canonical_url TEXT,
  content_type TEXT,
  content_bytes INTEGER,
  word_count INTEGER NOT NULL DEFAULT 0,
  h1_count INTEGER NOT NULL DEFAULT 0,
  robots_meta TEXT,
  has_json_ld INTEGER NOT NULL DEFAULT 0,
  fetched_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (audit_run_id, url)
);

CREATE INDEX IF NOT EXISTS idx_audit_runs_workspace_created
  ON audit_runs(workspace_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_audit_runs_provider_job
  ON audit_runs(provider, provider_job_id);

CREATE INDEX IF NOT EXISTS idx_audit_pages_run_status
  ON audit_pages(audit_run_id, crawl_status);
