import * as v from "valibot";
import { refusal } from "./answers.ts";
import type { Family } from "./capabilities.ts";
import { RouteMismatch } from "./request.ts";
import { finiteNumber, probability } from "./schema.ts";

type Extraction = {
  extract: string;
  type?: "text" | "number" | "date" | "time" | "datetime" | "duration";
  limit?: number;
  unit?: string;
};
type Numeric = { range: [number, number]; unit?: string; step?: number };
type Forecast = Numeric & { forecast: string; horizon: number; interval: string };
export type ValueQuestion = Extraction | (Numeric & { estimate: string }) | Forecast;

const scalar = v.union([finiteNumber, v.string()]);
const numbers = v.optional(v.union([finiteNumber, v.array(finiteNumber)]));
const offset = v.pipe(v.number(), v.safeInteger(), v.minValue(0));
const span = v.nullable(v.strictTuple([offset, offset]));
const distribution = {
  mean: numbers,
  median: numbers,
  p10: numbers,
  p90: numbers,
  p_below: v.optional(probability),
  p_above: v.optional(probability),
};
const result = v.object({
  type: v.string(),
  value: v.nullable(v.union([scalar, v.array(scalar)])),
  span: v.optional(span),
  spans: v.optional(v.array(span)),
  unit: v.optional(v.string()),
  confidence: v.optional(probability),
  confidences: v.optional(v.array(probability)),
  p_null: v.optional(probability),
  ...distribution,
  steps: v.optional(v.array(v.object({ value: finiteNumber, ...distribution }))),
});

type Result = v.InferOutput<typeof result>;
type Metadata = Omit<Result, "type" | "value" | "span" | "spans" | "confidences"> & { source: string };

function invalid(id: string) {
  return new Error(id + "：提取类型、值或序列长度与请求不符");
}

// OpenRouter 按码点计数。仅交付与原文回切吻合的 UTF-16 位置。
function locations(id: string, text: string, values: (string | number)[], spans: v.InferOutput<typeof span>[]) {
  const offsets = [0];
  for (const char of text) offsets.push(offsets[offsets.length - 1] + char.length);
  return values.map((quote, index) => {
    const pair = spans[index];
    if (!pair || pair[0] >= pair[1] || pair[1] >= offsets.length) {
      throw new Error(id + "：缺少可核验的原文位置");
    }
    const start = offsets[pair[0]];
    const end = offsets[pair[1]];
    if (text.slice(start, end) !== quote) throw new Error(id + "：返回位置与原文不符");
    return { part: 0, start, end, quote };
  });
}

const durationUnits = ["seconds", "minutes", "hours", "days", "weeks", "months", "years"];

export function validateValue(id: string, question: ValueQuestion) {
  if (!("extract" in question)) {
    if (question.range[0] >= question.range[1]) throw new Error(id + "：range 须严格递增");
    return;
  }
  const { type = "text", limit = 1, unit } = question;
  if (limit > 1 && !["text", "number", "date"].includes(type)) {
    throw new Error(id + "：仅文本、数字、日期支持多值");
  }
  if (type === "duration" && unit && !durationUnits.includes(unit)) {
    throw new Error(id + "：时长单位请使用 " + durationUnits.join("、"));
  }
}

function extractionWire(id: string, family: Family, question: Extraction) {
  const { extract, type = "text", limit = 1, unit } = question;
  if (family === "scaledown" && (type !== "text" || unit)) {
    throw new RouteMismatch(id + "：ScaleDown 只接入无单位文本提取");
  }
  return {
    type: (limit > 1 ? "multi_extract_" : "extract_") + type,
    instructions: extract,
    ...(unit && { criteria: { unit } }),
  };
}

function wire(id: string, family: Family, question: ValueQuestion) {
  if ("extract" in question) return extractionWire(id, family, question);
  if (family !== "clairic") throw new Error(id + "：估计和预测当前只接入 OpenRouter Clairic");
  const { range: [min, max], step, unit } = question;
  const criteria = { min, max, ...(step !== undefined && { step }), ...(unit && { unit }) };
  if ("estimate" in question) return { type: "extract_estimate", instructions: question.estimate, criteria };
  return {
    type: "extract_forecast",
    instructions: question.forecast,
    criteria: { ...criteria, horizon: question.horizon, interval: question.interval },
  };
}

function readForecast(id: string, question: Forecast, value: Result["value"], info: Metadata) {
  if (!Array.isArray(value) || !value.every(item => typeof item === "number")) throw invalid(id);
  const sequences = [value, info.steps, info.mean, info.median, info.p10, info.p90];
  if (sequences.some(items => Array.isArray(items) && items.length !== question.horizon)) throw invalid(id);
  return { ...info, type: "forecast" as const, interval: question.interval, value };
}

function extractedItems(id: string, question: Extraction, response: Result) {
  const { value, confidences } = response;
  const many = (question.limit ?? 1) > 1;
  if (value !== null && Array.isArray(value) !== many) throw invalid(id);
  const items = value === null ? [] : [value].flat();
  const expected = question.type === "number" || question.type === "duration" ? "number" : "string";
  if (items.some(item => typeof item !== expected)) throw invalid(id);
  if (confidences && confidences.length !== items.length) throw invalid(id);
  return items;
}

function readExtraction(
  id: string,
  question: Extraction,
  response: Result,
  info: Metadata,
  text: string | undefined,
) {
  const { limit = 1, type = "text" } = question;
  const many = limit > 1;
  const all = extractedItems(id, question, response);
  const items = all.slice(0, limit);
  const details = {
    ...info,
    ...(many && { limited: all.length > limit }),
    ...(response.confidences && { confidences: response.confidences.slice(0, limit) }),
  };
  if (text === undefined) {
    return { ...details, type: "extract" as const, valueType: type, value: many ? items : response.value };
  }
  const spans = many ? response.spans ?? [] : [response.span ?? null];
  if (many && spans.length !== all.length) throw invalid(id);
  const hits = locations(id, text, items, spans);
  return {
    ...details,
    type: "locate" as const,
    media: "text" as const,
    ...(many ? { locations: hits } : { location: hits[0] ?? null }),
  };
}

export function prepareValue(
  id: string,
  family: Family | undefined,
  input: ValueQuestion,
  text: string,
  locate = false,
) {
  if (family !== "clairic" && family !== "scaledown" && family !== "schematron") {
    throw new Error(id + "：此路线未接入原生提取，请选 OpenRouter Clairic");
  }
  const question = wire(id, family, input);
  function read(raw: unknown) {
    if (v.is(refusal, raw)) return { type: "refusal" as const };
    const parsed = v.safeParse(result, raw);
    if (!parsed.success || parsed.output.type !== question.type) throw invalid(id);
    const { type: source, span, spans, value, confidences, ...metadata } = parsed.output;
    const info = { ...metadata, source, ...(input.unit && { unit: metadata.unit ?? input.unit }) };
    if ("forecast" in input) return readForecast(id, input, value, info);
    if ("extract" in input) return readExtraction(id, input, parsed.output, info, locate ? text : undefined);
    if (typeof value !== "number") throw invalid(id);
    return { ...info, type: "estimate" as const, value };
  }
  return { question, read };
}
