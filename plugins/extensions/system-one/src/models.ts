import * as v from "valibot";
import data from "../resources/models.json" with { type: "json" };
import { systemOneSettings, type SystemOneSettings } from "../settings.ts";
import { readSnapshot } from "./snapshot.ts";
import { aaDecisionIndex } from "./benchmarks.ts";
import { catalog, supports, type Capabilities, type Profile } from "./capabilities.ts";
import { finiteNumber, jsonObject } from "./schema.ts";

type Query = {
  model?: string;
  format?: string;
  input?: string;
  question?: string;
  context?: number;
  native?: boolean;
};

function nativeMethods({ questions, split, locate }: Capabilities) {
  const methods: Record<string, boolean | Record<string, boolean>> = {};
  for (const kind of questions) methods[kind] = true;
  if (split) methods.multiChoice = false;
  if (locate) methods.locate = Object.fromEntries(Object.entries(locate).map(([target, info]) => [target, info.native]));
  return methods;
}

function matchesCapability(group: Capabilities, { input, question, native }: Query) {
  if (question === "multiChoice") return group.split === true && native !== true && supports(group, input);
  if (!supports(group, input, question)) return false;
  if (native === undefined) return true;
  return Object.entries(nativeMethods(group)).some(([kind, method]) => {
    if (question !== undefined && kind !== question) return false;
    if (typeof method === "boolean") return method === native;
    return input === undefined ? Object.values(method).includes(native) : method[input] === native;
  });
}

// 本机目录只补充已登记路线的数值，不能改变协议、能力或发送目标。
const gateway = v.nullish(v.pipe(jsonObject, v.strictObject({
  contextTokens: v.nullish(v.pipe(v.number(), v.safeInteger(), v.minValue(1)), null),
  inputUsdPerMillionTokens: v.nullish(v.pipe(finiteNumber, v.minValue(0)), null),
})), null);
const gateways = v.pipe(jsonObject, v.object({ vercel: gateway, openrouter: gateway }));
const snapshot = v.object({ models: v.pipe(jsonObject, v.record(v.string(), v.object({ gateways }))) });

async function loadParameters(settings?: SystemOneSettings) {
  return (await readSnapshot("modelsSnapshot", "模型参数快照", snapshot, settings))?.models;
}

function matchingFormats({ formats, family }: Profile, query: Query) {
  if (!matchesCapability(data.families[family], query)) return [];
  return formats.filter(key => query.format === undefined || query.format === key);
}

function fits(context: number | undefined, window: number | null | undefined) {
  return context === undefined || (window != null && window >= context);
}

export async function* matchingRoutes(query: Pick<Query, "format" | "context">) {
  const parameters = await loadParameters();
  for (const [model, profile] of catalog) {
    const local = parameters?.[model]?.gateways;
    for (const format of matchingFormats(profile, query)) {
      const contextTokens = local?.[format]?.contextTokens ?? null;
      if (fits(query.context, contextTokens)) yield { model, format, contextTokens };
    }
  }
}

async function listModels(query: Query, settings: SystemOneSettings) {
  const candidates = [...catalog].flatMap(([model, profile]) => {
    const formats = matchingFormats(profile, query);
    return formats.length ? [{ model, formats, purpose: data.families[profile.family].purpose }] : [];
  });
  if (!candidates.length || query.context === undefined) return candidates;
  const parameters = await loadParameters(settings);
  return candidates.flatMap(candidate => {
    const local = parameters?.[candidate.model]?.gateways;
    const formats = candidate.formats.filter(key => fits(query.context, local?.[key]?.contextTokens));
    return formats.length ? [{ ...candidate, formats }] : [];
  });
}

export function models(query: Query) {
  return queryModels(query, systemOneSettings());
}

export async function queryModels(query: Query, settings: SystemOneSettings) {
  const { model } = query;
  const scope = "本地适配目录；不查询账号权限、余额或实时在线状态。";
  if (model === undefined) {
    return { scope, models: await listModels(query, settings) };
  }

  const profile = catalog.get(model);
  if (!profile) throw new Error("本地目录未收录该型号；用 system-one models 查看已登记的路线");
  const candidates = matchingFormats(profile, query);
  const local = candidates.length ? (await loadParameters(settings))?.[model]?.gateways : undefined;
  const formats = candidates.filter(key => fits(query.context, local?.[key]?.contextTokens));
  if (!formats.length) {
    throw new Error(model + " 不符合指定的协议、输入、题型、上下文或原生能力筛选条件");
  }
  const { family } = profile;
  const group: Capabilities & { purpose: string; constraint?: string } = data.families[family];
  const { purpose: _, split, locate, ...details } = group;
  return structuredClone({
    scope,
    model,
    formats,
    ...details,
    native: nativeMethods(group),
    ...(locate && { locate: Object.fromEntries(Object.entries(locate).map(([key, info]) => [key, info.description])) }),
    ...(split && { selection: data.selection }),
    gateways: Object.fromEntries(formats.map(key => [key, local?.[key] ?? null])),
    aaDecisionIndex: await aaDecisionIndex(model, settings),
  });
}
