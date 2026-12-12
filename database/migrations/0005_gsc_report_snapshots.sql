PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS gsc_sync_runs (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  requested_by TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  property_url TEXT NOT NULL,
  dimension TEXT NOT NULL CHECK (dimension IN ('query', 'page', 'country', 'device', 'date')),
  start_date TEXT NOT NULL,
  end_date TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('running', 'completed', 'failed')),
  row_count INTEGER NOT NULL DEFAULT 0,
  error_code TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  completed_at TEXT
);

CREATE TABLE IF NOT EXISTS gsc_performance_rows (
  id TEXT PRIMARY KEY,
  sync_run_id TEXT NOT NULL REFERENCES gsc_sync_runs(id) ON DELETE CASCADE,
  row_key TEXT NOT NULL,
  keys_json TEXT NOT NULL,
  clicks REAL NOT NULL DEFAULT 0,
  impressions REAL NOT NULL DEFAULT 0,
  ctr REAL NOT NULL DEFAULT 0,
  position REAL NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (sync_run_id, row_key)
);

CREATE INDEX IF NOT EXISTS idx_gsc_sync_runs_site_created
  ON gsc_sync_runs(site_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_gsc_rows_run_clicks
  ON gsc_performance_rows(sync_run_id, clicks DESC);
