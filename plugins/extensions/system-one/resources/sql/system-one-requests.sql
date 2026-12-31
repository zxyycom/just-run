-- 一次发送回调一行；不把业务题名、候选、材料、答案或账户写入统计。
CREATE TABLE IF NOT EXISTS system_one_requests (
  request_id TEXT PRIMARY KEY,
  started_at TEXT NOT NULL,
  model TEXT NOT NULL,
  format TEXT NOT NULL,
  provider TEXT NOT NULL,
  via TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('ok', 'refusal', 'failed', 'cancelled')),
  stage TEXT NOT NULL CHECK (stage IN ('transport', 'decode', 'done')),
  question_types TEXT NOT NULL CHECK (json_valid(question_types)),
  media_types TEXT NOT NULL CHECK (json_valid(media_types)),
  question_count INTEGER NOT NULL CHECK (question_count > 0),
  upstream_questions INTEGER NOT NULL CHECK (upstream_questions > 0),
  candidates INTEGER NOT NULL CHECK (candidates >= 0),
  input_tokens INTEGER CHECK (input_tokens >= 0),
  output_tokens INTEGER CHECK (output_tokens >= 0),
  cost_usd REAL CHECK (cost_usd >= 0),
  request_bytes INTEGER CHECK (request_bytes >= 0),
  response_bytes INTEGER CHECK (response_bytes >= 0),
  prepare_ms REAL NOT NULL CHECK (prepare_ms >= 0),
  encode_ms REAL NOT NULL CHECK (encode_ms >= 0),
  transport_ms REAL NOT NULL CHECK (transport_ms >= 0),
  decode_ms REAL CHECK (decode_ms >= 0),
  elapsed_ms REAL NOT NULL CHECK (elapsed_ms >= 0),
  attempt_id TEXT,
  text_bytes INTEGER,
  attachment_bytes INTEGER,
  CHECK ((stage = 'done') = (outcome IN ('ok', 'refusal'))),
  CHECK ((stage = 'transport') = (decode_ms IS NULL))
) STRICT;

CREATE INDEX IF NOT EXISTS system_one_requests_started_at ON system_one_requests(started_at);
CREATE INDEX IF NOT EXISTS system_one_requests_attempt_id
  ON system_one_requests(attempt_id) WHERE attempt_id IS NOT NULL;
