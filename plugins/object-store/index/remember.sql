INSERT INTO confirmed (id, checked_ms, until_ms) VALUES (?, ?, ?)
ON CONFLICT (id) DO UPDATE SET
    checked_ms = excluded.checked_ms,
    until_ms = excluded.until_ms;
