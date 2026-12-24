DELETE FROM confirmed_v2 WHERE until_ms <= ? OR checked_ms > ?;
