-- Only active sessions are accepted. Store a digest, never a usable credential.
CREATE TABLE IF NOT EXISTS auth_sessions (
  digest TEXT PRIMARY KEY NOT NULL,
  expires_at INTEGER NOT NULL
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS auth_sessions_expiry ON auth_sessions(expires_at);
