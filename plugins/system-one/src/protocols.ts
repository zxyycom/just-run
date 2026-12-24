import * as v from "valibot";
import type { Predicate } from "./answers.ts";
import type { Request } from "./questions.ts";
import { finiteNumber, jsonObject } from "./schema.ts";

const count = v.nullish(v.pipe(v.number(), v.safeInteger(), v.minValue(0)));
const decimal = v.pipe(v.string(), v.regex(/^\d+(?:\.\d+)?(?:e[-+]?\d+)?$/i), v.transform(Number));
const cost = v.nullish(v.pipe(v.union([v.number(), decimal]), finiteNumber, v.minValue(0)));
const usageSchema = v.pipe(jsonObject, v.object({
  inputTokens: count,
  outputTokens: count,
  input_tokens: count,
  output_tokens: count,
  cost,
}));
const gateway = v.pipe(jsonObject, v.object({ cost }));
const providerMetadata = v.pipe(jsonObject, v.object({ gateway: v.nullish(gateway) }));
const reply = v.object({
  truncated: v.optional(v.boolean()),
  model: v.nullish(v.string()),
  answers: jsonObject,
  usage: v.nullish(usageSchema),
  providerMetadata: v.nullish(providerMetadata),
});

type Reply = v.InferOutput<typeof reply>;
type Prepared = {
  input: Request;
  questions: Record<string, object>;
  materialInput: Request["input"];
  values: boolean;
};

export type Protocol = {
  path: string;
  predicate: Predicate;
  headers(model: string): Record<string, string>;
  text(value: string): string | object;
  attachment(mediaType: string, base64: string): object;
  body(plan: Prepared, state: unknown[]): Record<string, unknown>;
  costUsd(response: Reply): number | null;
};

// 协议只决定线上表示，供应商和账户由发送通道选择。
export const protocols: Record<Request["format"], Protocol> = {
  vercel: {
    path: "v4/ai/decision-model",
    predicate: "boolean",
    headers: model => ({
      "ai-model-id": model,
      "ai-decision-model-specification-version": "4",
      "ai-gateway-protocol-version": "0.0.1",
    }),
    text: text => ({ type: "text", text }),
    attachment: (mediaType, data) => ({ type: "file", mediaType, data: { type: "data", data } }),
    body: ({ questions }, stateParts) => ({ stateParts, questions }),
    costUsd: response => response.providerMetadata?.gateway?.cost ?? null,
  },
  openrouter: {
    path: "api/v1/decisions",
    predicate: "noul",
    headers: () => ({}),
    text: text => text,
    attachment: (mediaType, data) => ({ type: "image_url", image_url: { url: "data:" + mediaType + ";base64," + data } }),
    body({ input, materialInput, values, questions }, state) {
      const source = typeof materialInput === "string" ? materialInput : values ? materialInput[0] : state;
      return { model: input.model, state: source, questions };
    },
    costUsd: response => response.usage?.cost ?? null,
  },
};

export function readReply(format: Request["format"], raw: unknown) {
  const result = v.safeParse(reply, raw);
  if (!result.success) throw new Error(format + "：决策响应格式错误");
  const { answers, usage, model, truncated } = result.output;
  return {
    ...(truncated !== undefined && { truncated }),
    resolvedModel: model ?? null,
    answers,
    usage: {
      inputTokens: usage?.inputTokens ?? usage?.input_tokens ?? null,
      outputTokens: usage?.outputTokens ?? usage?.output_tokens ?? null,
      costUsd: protocols[format].costUsd(result.output),
    },
  };
}
