PRAGMA foreign_keys = ON;

ALTER TABLE integrations ADD COLUMN credentials_ciphertext TEXT;
ALTER TABLE integrations ADD COLUMN credentials_iv TEXT;
ALTER TABLE integrations ADD COLUMN token_expiry_at TEXT;
ALTER TABLE integrations ADD COLUMN scopes TEXT;

CREATE TABLE IF NOT EXISTS oauth_states (
  state_hash TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_verifier_ciphertext TEXT NOT NULL,
  code_verifier_iv TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  consumed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_oauth_states_expiry ON oauth_states(expires_at);
