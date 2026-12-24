SELECT expires_ms FROM confirmed_v2
WHERE id = ? AND checked_ms <= ? AND until_ms > ?;
