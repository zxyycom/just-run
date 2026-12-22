SELECT 1 AS hit FROM confirmed
WHERE id = ? AND checked_ms <= ? AND until_ms > ?;
