import execution from "../resources/schemas/request.schema.json" with { type: "json" };
import result from "../resources/schemas/result.schema.json" with { type: "json" };
import type { Request } from "./questions.ts";
import { checkSchema, matchSchema } from "./request.ts";

const via = { "$magpie.native": {} };
const parcel = {
  format: "vercel",
  via,
  model: "google/gemini-decision-2",
  input: "包裹于周二送达。外包装破损。",
} as const;
const orders = {
  format: "openrouter",
  via,
  model: "cloudflare/clairic",
  input: "最近四天的订单数依次为 10、12、14、16。",
} as const;

// 动作示例带有回调；单次命令移除它，避免输入改变发送通道。
export const examples = {
  boolean: {
    ...parcel,
    questions: { arrived: { boolean: "包裹已送达吗？" } },
  },
  choice: {
    ...parcel,
    questions: {
      day: {
        choice: "哪天送达？",
        options: { monday: "周一", tuesday: "周二", other: "其他或未说明" },
      },
    },
  },
  score: {
    ...parcel,
    questions: { damage: { score: "包装损坏程度？", range: [0, 100] } },
  },
  locate: {
    ...parcel,
    questions: { damage: { locate: "哪一句提到了包装破损？", media: "text" } },
  },
  extract: {
    ...orders,
    questions: { count: { extract: "最后一天的订单数", type: "number" } },
  },
  estimate: {
    ...orders,
    questions: { count: { estimate: "明天的订单数", range: [0, 100], step: 1 } },
  },
  forecast: {
    ...orders,
    questions: {
      counts: {
        forecast: "每日订单数",
        range: [0, 100],
        step: 1,
        horizon: 2,
        interval: "day",
      },
    },
  },
} satisfies Record<string, Request>;

function isKind(kind: string): kind is keyof typeof examples {
  return Object.hasOwn(examples, kind);
}

function questionKind(kind: string) {
  if (!isKind(kind)) throw new Error("请指定题型：" + Object.keys(examples).join("、"));
  return kind;
}

export function example({ kind }: { kind: string }) {
  return structuredClone(examples[questionKind(kind)]);
}

// 单题只携带可达的本地定义，避免每次查询都输出其他题型。
function referencedDefinitions(roots: unknown[]) {
  const definitions: Record<string, unknown> = {};
  const available = new Map(Object.entries(result.definitions));
  function collect(node: unknown) {
    if (!node || typeof node !== "object") return;
    if ("$ref" in node && typeof node.$ref === "string") {
      const name = node.$ref.slice("#/definitions/".length);
      if (Object.hasOwn(definitions, name)) return;
      const definition = available.get(name);
      if (!definition) throw new Error("result.schema.json：未找到引用的答案定义 " + name);
      definitions[name] = definition;
      collect(definition);
    }
    Object.values(node).forEach(collect);
  }
  collect(roots);
  return definitions;
}

export function resultSchema({ kind }: { kind?: string } = {}) {
  if (kind === undefined) return structuredClone(result);
  const oneOf = [result.definitions[questionKind(kind)], result.definitions.refusal];
  return structuredClone({
    title: "System One · " + kind + " 答案",
    type: "object",
    oneOf,
    definitions: referencedDefinitions(oneOf),
  });
}

export function questionSchema(input: { kind?: string }) {
  if (input.kind === "match") return structuredClone(matchSchema);
  if (input.kind === undefined) {
    return structuredClone({
      ...checkSchema, title: execution.title, required: [...checkSchema.required, ...execution.required],
    });
  }
  const kind = questionKind(input.kind);
  const question = checkSchema.properties.questions.additionalProperties;
  const variants = question.oneOf.filter(branch => Object.hasOwn(branch.properties, kind));
  if (!variants.length) throw new Error("request.schema.json：缺少题型 " + kind);

  // locate 保留两类位置；estimate 与 forecast 共用分支，须再限定题干。
  const base = { title: "System One · " + kind, type: "object", definitions: checkSchema.definitions };
  if (variants.length > 1) return structuredClone({ ...base, oneOf: variants });
  const [branch] = variants;
  return structuredClone({ ...base, ...branch, required: [...new Set([kind, ...branch.required])] });
}

export function singleExample(input: { kind: string }) {
  const { via: _via, ...request } = example(input);
  return request;
}
