import data from "../resources/models.json" with { type: "json" };
import type { PlanningRequest, Request } from "./questions.ts";
import { kindOf, RouteMismatch } from "./request.ts";

export type Family = keyof typeof data.families;
type Format = Request["format"];
export type Profile = { formats: Format[]; family: Family };
export type Capabilities = {
  inputs: string[];
  questions: string[];
  locate?: Record<string, { native: boolean; description: string }>;
  split?: boolean;
};

function isFamily(name: string): name is Family {
  return Object.hasOwn(data.families, name);
}

export const catalog = new Map<string, Profile>();
for (const [model, { formats, family }] of Object.entries(data.models)) {
  if (!isFamily(family) || !formats.length ||
      !formats.every((format): format is Format => format === "vercel" || format === "openrouter")) {
    throw new Error("models.json：" + model + " 的能力组或协议无效");
  }
  catalog.set(model, { formats, family });
}

// 输入模态与定位目标是两个维度，例如图片可用于判断，但不一定能框选。
export function supports(group: Capabilities, input?: string, question?: string) {
  if (question !== undefined && !group.questions.includes(question)) return false;
  if (input === undefined) return true;
  return group.inputs.includes(input) && (question !== "locate" || Object.hasOwn(group.locate ?? {}, input));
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
