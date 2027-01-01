CREATE TABLE IF NOT EXISTS pages_tickets (
  digest TEXT PRIMARY KEY,
  challenge TEXT NOT NULL,
  user_id TEXT NOT NULL,
  login TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS pages_tickets_expiry ON pages_tickets(expires_at);
