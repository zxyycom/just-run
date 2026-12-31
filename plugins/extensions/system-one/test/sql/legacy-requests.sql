-- 0.9.3 的表和按列追加方式。升级前后各由旧端写一笔。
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
  CHECK ((stage = 'done') = (outcome IN ('ok', 'refusal'))),
  CHECK ((stage = 'transport') = (decode_ms IS NULL))
) STRICT;

CREATE INDEX IF NOT EXISTS system_one_requests_started_at ON system_one_requests(started_at);

INSERT INTO system_one_requests (
  request_id, started_at, model, format, provider, via, outcome, stage,
  question_types, media_types, question_count, upstream_questions, candidates,
  input_tokens, output_tokens, cost_usd, request_bytes, response_bytes,
  prepare_ms, encode_ms, transport_ms, decode_ms, elapsed_ms
) VALUES (
  lower(hex(randomblob(16))), '2026-01-01T00:00:00.000Z', 'test/model', 'vercel', 'vercel', '$offline', 'ok', 'done',
  '["boolean"]', '[]', 1, 1, 0, 5, 1, 0, NULL, NULL, 1, 2, 3, 4, 10
);
