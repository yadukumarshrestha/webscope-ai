PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS audit_links (
  id TEXT PRIMARY KEY,
  audit_run_id TEXT NOT NULL REFERENCES audit_runs(id) ON DELETE CASCADE,
  source_url TEXT NOT NULL,
  target_url TEXT NOT NULL,
  anchor_text TEXT,
  rel_nofollow INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (audit_run_id, source_url, target_url)
);

CREATE INDEX IF NOT EXISTS idx_audit_links_run_source
  ON audit_links(audit_run_id, source_url);

CREATE INDEX IF NOT EXISTS idx_audit_links_run_target
  ON audit_links(audit_run_id, target_url);

CREATE TRIGGER IF NOT EXISTS security_audit_events_no_update
BEFORE UPDATE ON security_audit_events
BEGIN
  SELECT RAISE(ABORT, 'security audit events are append-only');
END;

CREATE TRIGGER IF NOT EXISTS security_audit_events_retention_guard
BEFORE DELETE ON security_audit_events
WHEN OLD.created_at >= datetime('now', '-365 days')
BEGIN
  SELECT RAISE(ABORT, 'security audit events must be retained for at least 365 days');
END;
