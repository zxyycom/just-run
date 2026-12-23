import * as v from "valibot";
import type { Score } from "./questions.ts";

export const finiteNumber = v.pipe(v.number(), v.finite());
export const probability = v.pipe(v.number(), v.minValue(0), v.maxValue(1));
export const refusal = v.object({ type: v.literal("refusal") });
// Valibot 的 object/record 也能遍历数组；协议的映射不能用数组代替。
export const jsonObject = v.custom<Record<string, unknown>>(value =>
  !!value && typeof value === "object" && !Array.isArray(value)
);

const confidence = v.optional(probability);
const probabilities = v.optional(v.pipe(jsonObject, v.record(v.string(), probability)));
const box = v.pipe(
  v.object({ top: probability, left: probability, bottom: probability, right: probability }),
  v.check(bounds => bounds.top < bounds.bottom && bounds.left < bounds.right),
);
const answer = v.variant("type", [
  v.object({ type: v.literal("boolean"), probability, confidence }),
  v.object({ type: v.literal("noul"), noul: probability, confidence }),
  v.object({ type: v.literal("score"), score: finiteNumber, probabilities, confidence }),
  v.object({ type: v.literal("choice"), choice: v.string(), probabilities, confidence }),
  v.object({ type: v.literal("box"), confidence, box }),
  refusal,
]);

type Answer = v.InferOutput<typeof answer>;
export type Predicate = "boolean" | "noul";
export type TextSpan = { part: number; start: number; end: number; quote: string };
export type TimeSpan = { startSeconds: number; endSeconds: number };
export type Target =
  | { media: "text"; positions: Map<string, TextSpan> }
  | { media: "audio" | "video"; positions: Map<string, TimeSpan> };

function read(id: string, raw: unknown) {
  const parsed = v.safeParse(answer, raw);
  if (!parsed.success) throw new Error(id + "：答案缺失或格式错误");
  return parsed.output;
}

export function readBoolean(id: string, expected: Predicate, raw: unknown) {
  const item = read(id, raw);
  if (item.type === "refusal") return item;
  if (item.type !== expected) throw new Error(id + "：返回题型与判断协议不符");
  if (item.type === "boolean") return item;
  const { noul, ...rest } = item;
  return { ...rest, type: "boolean" as const, probability: noul };
}

export function readBox(id: string, raw: unknown) {
  const item = read(id, raw);
  if (item.type === "refusal") return item;
  if (item.type !== "box") throw new Error(id + "：返回题型与图片定位不符");
  const { box, ...rest } = item;
  return { ...rest, type: "locate", media: "image", source: "box", location: box } as const;
}

function weightedScore(id: string, points: number[], weights: Extract<Answer, { type: "score" }>["probabilities"]) {
  if (!weights || Object.keys(weights).length !== points.length ||
      points.some((_, index) => !Object.hasOwn(weights, index))) {
    throw new Error(id + "：非等距分值需要完整的等级概率");
  }
  const sum = Object.values(weights).reduce((total, weight) => total + weight, 0);
  if (Math.abs(sum - 1) > 0.001) throw new Error(id + "：等级概率之和不为 1");
  return points.reduce((total, point, index) => total + point * (weights[index] / sum), 0);
}

export function readScore(id: string, question: Score, levels: string[], raw: unknown) {
  const item = read(id, raw);
  if (item.type === "refusal") return item;
  if (item.type !== "score") throw new Error(id + "：返回题型与评分不符");

  const last = levels.length - 1;
  const rawScore = item.score;
  if (rawScore < 0 || rawScore > last) throw new Error(id + "：评分越界");
  const { range, values } = question;
  let score = rawScore;
  if (range) {
    const ratio = rawScore / last;
    score = (1 - ratio) * range[0] + ratio * range[1];
  }
  if (values) score = weightedScore(id, values, item.probabilities);
  if (!Number.isFinite(score)) throw new Error(id + "：评分超出数值范围");
  return { ...item, rawScore, score, levels, ...(range && { range }), ...(values && { values }) };
}

export function readChoice(id: string, criteria: Record<string, string>, target: Target | undefined, raw: unknown) {
  const item = read(id, raw);
  if (item.type === "refusal") return item;
  if (item.type !== "choice") throw new Error(id + "：返回题型与选择题不符");
  if (!Object.hasOwn(criteria, item.choice)) {
    throw new Error(id + (target?.media === "text" ? "：返回了未知的文本位置" : "：返回了未知的选项"));
  }
  if (Object.keys(item.probabilities ?? {}).some(key => !Object.hasOwn(criteria, key))) {
    throw new Error(id + "：概率包含未知的选项");
  }
  if (!target) return item;
  const info = { ...item, type: "locate", source: "choice" } as const;
  if (target.media === "text") {
    return { ...info, media: "text" as const, location: target.positions.get(item.choice) ?? null };
  }
  return { ...info, media: target.media, location: target.positions.get(item.choice) ?? null };
}
