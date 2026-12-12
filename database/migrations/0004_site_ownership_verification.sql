PRAGMA foreign_keys = ON;

ALTER TABLE sites ADD COLUMN verification_token TEXT;
ALTER TABLE sites ADD COLUMN verification_method TEXT NOT NULL DEFAULT 'dns_txt';
ALTER TABLE sites ADD COLUMN verified_at TEXT;
ALTER TABLE sites ADD COLUMN verification_last_checked_at TEXT;

CREATE INDEX IF NOT EXISTS idx_sites_verification_status
  ON sites(workspace_id, verification_status);
