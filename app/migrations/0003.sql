-- A conditional refresh reads one tag instead of scanning the user's full history.
-- Random change markers work even if timestamps tie or a backup is later restored.
CREATE TABLE IF NOT EXISTS app_state_tags (
  user_id TEXT PRIMARY KEY,
  tag TEXT NOT NULL
);

INSERT OR IGNORE INTO app_state_tags (user_id, tag)
SELECT user_id, lower(hex(randomblob(16))) FROM app_records GROUP BY user_id;

CREATE TRIGGER IF NOT EXISTS app_state_insert AFTER INSERT ON app_records
BEGIN
  INSERT INTO app_state_tags (user_id, tag) VALUES (NEW.user_id, lower(hex(randomblob(16))))
  ON CONFLICT(user_id) DO UPDATE SET tag = excluded.tag;
END;

CREATE TRIGGER IF NOT EXISTS app_state_update AFTER UPDATE ON app_records
BEGIN
  UPDATE app_state_tags SET tag = lower(hex(randomblob(16))) WHERE user_id = NEW.user_id;
END;

CREATE TRIGGER IF NOT EXISTS app_state_delete AFTER DELETE ON app_records
BEGIN
  UPDATE app_state_tags SET tag = lower(hex(randomblob(16))) WHERE user_id = OLD.user_id;
END;
