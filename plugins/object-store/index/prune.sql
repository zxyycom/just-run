DELETE FROM confirmed WHERE until_ms <= ? OR checked_ms > ?;
