-- Student identities are independent of the GitHub owner's numeric ID.
-- Only hashes of one-time invite tokens are persisted.
CREATE TABLE IF NOT EXISTS students (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  username TEXT NOT NULL COLLATE NOCASE,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  course_ids TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(course_ids) AND json_type(course_ids)='array'),
  invite_hash TEXT UNIQUE,
  invite_until INTEGER,
  salt TEXT,
  verifier TEXT,
  revision TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  window_until INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  last_login INTEGER,
  UNIQUE(owner_id, username),
  CHECK ((verifier IS NULL) = (salt IS NULL)),
  CHECK ((invite_hash IS NULL) = (invite_until IS NULL))
);
