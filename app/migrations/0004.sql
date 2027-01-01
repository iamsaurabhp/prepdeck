-- Kept separate from study records, revisions and exports. One row per owner.
CREATE TABLE IF NOT EXISTS admin_login (
  user_id TEXT PRIMARY KEY,
  username TEXT NOT NULL,
  salt TEXT NOT NULL,
  verifier TEXT NOT NULL,
  revision TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  window_until INTEGER NOT NULL DEFAULT 0
);
