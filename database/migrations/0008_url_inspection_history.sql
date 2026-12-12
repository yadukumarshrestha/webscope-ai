PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS url_inspection_runs (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  requested_by TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  property_url TEXT NOT NULL,
  inspection_url TEXT NOT NULL,
  verdict TEXT,
  coverage_state TEXT,
  indexing_state TEXT,
  page_fetch_state TEXT,
  robots_txt_state TEXT,
  last_crawl_time TEXT,
  result_json TEXT NOT NULL,
  error_code TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_url_inspections_site_created
  ON url_inspection_runs(site_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_url_inspections_site_url
  ON url_inspection_runs(site_id, inspection_url, created_at DESC);
