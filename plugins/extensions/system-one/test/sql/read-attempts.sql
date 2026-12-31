SELECT request_id, attempt_id, outcome, stage, provider, via, question_types, question_count, upstream_questions,
       input_tokens, output_tokens, cost_usd, text_bytes, attachment_bytes, request_bytes, response_bytes,
       transport_ms, decode_ms,
       (SELECT value FROM other_tool) AS other_value
FROM system_one_requests
ORDER BY rowid;
