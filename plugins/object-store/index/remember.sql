INSERT INTO confirmed_v2 (id, checked_ms, until_ms, expires_ms) VALUES (?, ?, ?, ?)
ON CONFLICT (id) DO UPDATE SET
    checked_ms = excluded.checked_ms,
    until_ms = excluded.until_ms,
    expires_ms = excluded.expires_ms;
