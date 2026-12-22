CREATE TABLE IF NOT EXISTS confirmed (
    id TEXT PRIMARY KEY NOT NULL,
    checked_ms INTEGER NOT NULL,
    until_ms INTEGER NOT NULL CHECK (until_ms > checked_ms)
) STRICT, WITHOUT ROWID;
