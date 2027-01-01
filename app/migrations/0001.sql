-- The authenticated user ID always comes from the server, never the payload.
CREATE TABLE IF NOT EXISTS app_records (
  user_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN (
    'attempt', 'settings', 'bookmark', 'course', 'test',
    'question', 'revision', 'image', 'archive', 'profile'
  )),
  id TEXT NOT NULL,
  payload TEXT CHECK (payload IS NULL OR (
    length(CAST(payload AS BLOB)) <= 1048576 AND json_valid(payload) AND json_type(payload) = 'object'
  )),
  version INTEGER NOT NULL CHECK (version > 0),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, kind, id)
);

-- Keep every accepted edit, including the current version and deletion markers.
-- Triggers make a revision part of the same statement as the winning write.
CREATE TABLE IF NOT EXISTS app_versions (
  user_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('question', 'course', 'test')),
  id TEXT NOT NULL,
  payload TEXT,
  version INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, kind, id, version)
);

CREATE TRIGGER IF NOT EXISTS app_new_revision AFTER INSERT ON app_records
WHEN NEW.kind IN ('question', 'course', 'test')
BEGIN
  INSERT INTO app_versions (user_id, kind, id, payload, version, updated_at)
  VALUES (NEW.user_id, NEW.kind, NEW.id, NEW.payload, NEW.version, NEW.updated_at);
END;

CREATE TRIGGER IF NOT EXISTS app_edit_revision AFTER UPDATE ON app_records
WHEN NEW.kind IN ('question', 'course', 'test')
BEGIN
  INSERT INTO app_versions (user_id, kind, id, payload, version, updated_at)
  VALUES (NEW.user_id, NEW.kind, NEW.id, NEW.payload, NEW.version, NEW.updated_at);
END;

-- Separate immutable binary data from the lightweight records fetched on sync.
CREATE TABLE IF NOT EXISTS app_images (
  user_id TEXT NOT NULL,
  id TEXT NOT NULL,
  mime TEXT NOT NULL CHECK (mime IN ('image/png', 'image/jpeg', 'image/gif', 'image/webp')),
  data BLOB NOT NULL CHECK (length(data) BETWEEN 1 AND 921600),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, id)
);
