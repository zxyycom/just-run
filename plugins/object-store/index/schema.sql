CREATE TABLE IF NOT EXISTS confirmed_v2 (
    id TEXT PRIMARY KEY NOT NULL,
    checked_ms INTEGER NOT NULL,
    until_ms INTEGER NOT NULL CHECK (until_ms > checked_ms),
    expires_ms INTEGER
) STRICT, WITHOUT ROWID;
