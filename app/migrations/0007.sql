-- NULL is an ordinary user. No existing identity, invitation or login changes.
ALTER TABLE students ADD COLUMN access_policy TEXT
  CHECK (access_policy IS NULL OR (json_valid(access_policy) AND json_type(access_policy)='object'));
-- Delegated managers can only issue logins for ordinary users. Elevation of
-- such an account requires a new, owner-issued credential.
ALTER TABLE students ADD COLUMN delegated_credential INTEGER NOT NULL DEFAULT 0
  CHECK (delegated_credential IN (0,1));
