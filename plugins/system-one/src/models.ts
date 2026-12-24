import * as v from "valibot";
import data from "../resources/models.json" with { type: "json" };
import { readSnapshot } from "./snapshot.ts";
import { aaDecisionIndex } from "./benchmarks.ts";
import type { PlanningRequest, Request } from "./questions.ts";
import { kindOf, RouteMismatch } from "./request.ts";
import { finiteNumber, jsonObject } from "./schema.ts";

export type Family = keyof typeof data.families;
type Format = Request["format"];
type Profile = { formats: Format[]; family: Family };
type Capabilities = {
  inputs: string[];
  questions: string[];
  locate?: Record<string, { native: boolean; description: string }>;
  split?: boolean;
};
type Query = {
  model?: string;
  format?: string;
  input?: string;
  question?: string;
  context?: number;
  native?: boolean;
};

function isFamily(name: string): name is Family {
  return Object.hasOwn(data.families, name);
}

const catalog = new Map<string, Profile>();
for (const [model, { formats, family }] of Object.entries(data.models)) {
  if (!isFamily(family) || !formats.length ||
      !formats.every((format): format is Format => format === "vercel" || format === "openrouter")) {
    throw new Error("models.json：" + model + " 的能力组或协议无效");
  }
  catalog.set(model, { formats, family });
}

// 输入模态与定位目标是两个维度，例如图片可用于判断，但不一定能框选。
function supports(group: Capabilities, input?: string, question?: string) {
  if (question !== undefined && !group.questions.includes(question)) return false;
  if (input === undefined) return true;
  return group.inputs.includes(input) && (question !== "locate" || Object.hasOwn(group.locate ?? {}, input));
}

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

function loadParameters() {
  return readSnapshot("modelsSnapshot", "模型参数快照", snapshot)?.models;
}

function matchingFormats({ formats, family }: Profile, query: Query, parameters?: v.InferOutput<typeof gateways>) {
  if (!matchesCapability(data.families[family], query)) return [];
  return formats.filter(key => {
    if (query.format !== undefined && query.format !== key) return false;
    const window = parameters?.[key]?.contextTokens;
    return query.context === undefined || (window != null && window >= query.context);
  });
}

export function* matchingRoutes(query: Pick<Query, "format" | "context">) {
  const parameters = loadParameters();
  for (const [model, profile] of catalog) {
    const local = parameters?.[model]?.gateways;
    for (const format of matchingFormats(profile, query, local)) {
      yield { model, format, contextTokens: local?.[format]?.contextTokens ?? null };
    }
  }
}

function listModels(query: Query) {
  const parameters = query.context === undefined ? undefined : loadParameters();
  return [...catalog].flatMap(([model, profile]) => {
    const formats = matchingFormats(profile, query, parameters?.[model]?.gateways);
    return formats.length ? [{ model, formats, purpose: data.families[profile.family].purpose }] : [];
  });
}

export function models(query: Query) {
  const { model } = query;
  const scope = "本地适配目录；不查询账号权限、余额或实时在线状态。";
  if (model === undefined) {
    return { scope, models: listModels(query) };
  }

  const profile = catalog.get(model);
  if (!profile) throw new Error("本地目录未收录该型号；用 system-one models 查看已登记的路线");
  const local = loadParameters()?.[model]?.gateways;
  const formats = matchingFormats(profile, query, local);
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
    aaDecisionIndex: aaDecisionIndex(model),
  });
}

function modality(mime: string) {
  return mime === "application/pdf" ? "pdf" : mime.split("/")[0];
}

type Locate = Extract<Request["questions"][string], { locate: string }>;

function locateTarget(id: string, question: Locate, inputs: string[]) {
  const timed = inputs.find(input => input === "audio" || input === "video");
  if ("ranges" in question && !timed) throw new Error(id + "：时间定位需要唯一目标，请提供音频或视频");
  if (!question.media && timed && !("ranges" in question)) {
    throw new Error(id + "：音视频定位请提供候选秒区间 ranges");
  }
  return question.media ?? timed ?? inputs[0] ?? "text";
}

function selectRoute({ model, format, strict }: PlanningRequest, media: string[]) {
  const profile = catalog.get(model);
  const gateway = format === "vercel" ? "Vercel" : "OpenRouter";
  if (!profile) {
    if (strict === true) throw new Error("strict：本地目录未登记该型号，请用 system-one models 选择已登记型号");
    if (media.length) throw new Error("未收录，未验证的型号仅允许纯文本输入");
    return { route: gateway + " 未验证型号", group: data.unverified, inputs: [], family: undefined };
  }
  if (!profile.formats.includes(format)) {
    throw new Error(model + " 未登记协议 " + format + "，请使用 " + profile.formats.join("、"));
  }

  const group: Capabilities = data.families[profile.family];
  const route = gateway + " " + model;
  const inputs = media.map(modality);
  const unsupported = inputs.find(input => !supports(group, input));
  if (unsupported !== undefined) throw new RouteMismatch(route + " 不支持 " + unsupported + "，只接入 " + group.inputs.join("、"));
  return { route, group, inputs, family: profile.family };
}

function validateQuestion(
  id: string,
  question: Request["questions"][string],
  { group, family, inputs, route }: ReturnType<typeof selectRoute>,
) {
  const kind = kindOf(question);
  if (!kind || !supports(group, undefined, kind)) {
    throw new RouteMismatch(id + "：" + route + " 不支持题型 " + kind + "，可用决策题：" + group.questions.join("、"));
  }
  if (!family && "choice" in question && (question.limit ?? 1) > 1) {
    throw new Error(id + "：未验证的型号未确认支持原生多选，仅允许单选");
  }
  if (!("locate" in question)) return;
  const target = locateTarget(id, question, inputs);
  if (!supports(group, target, "locate")) {
    throw new RouteMismatch(id + "：" + route + " 不支持 " + target + " 定位，请用 models --input " + target + " --question locate 筛选");
  }
}

export function validateCapabilities(request: PlanningRequest, media: string[]) {
  const route = selectRoute(request, media);
  for (const [id, question] of Object.entries(request.questions)) validateQuestion(id, question, route);
  return { family: route.family, split: route.family !== undefined && route.group.split === true };
}
