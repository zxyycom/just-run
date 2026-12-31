INSERT INTO system_one_requests (
  request_id, attempt_id, started_at, model, format, provider, via, outcome, stage,
  question_types, media_types, question_count, upstream_questions, candidates,
  input_tokens, output_tokens, cost_usd, text_bytes, attachment_bytes, request_bytes, response_bytes,
  prepare_ms, encode_ms, transport_ms, decode_ms, elapsed_ms
) VALUES (
  $requestId, $attemptId, $startedAt, $model, $format, $provider, $via, $outcome, $stage,
  $questionTypes, $mediaTypes, $questionCount, $upstreamQuestions, $candidates,
  $inputTokens, $outputTokens, $costUsd, $textBytes, $attachmentBytes, $requestBytes, $responseBytes,
  $prepareMs, $encodeMs, $transportMs, $decodeMs, $elapsedMs
);
