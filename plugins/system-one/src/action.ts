import { checkActive, encodeInput, materials } from "./media.ts";
import { protocols, readReply } from "./protocols.ts";
import { prepareQuestions, prepareTask } from "./questions.ts";
import { kindOf, readRequest } from "./request.ts";

export type DecisionRequest = {
  provider: string;
  account?: string;
  path: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
};

export function prepare(request: unknown) {
  const input = readRequest(request);
  const via = input.via && Object.keys(input.via)[0];
  const task = prepareTask(input);
  const protocol = protocols[input.format];
  const plan = prepareQuestions(input, task, protocol.predicate);
  const parts = plan.materialInput === input.input ? task.parts : materials({ input: plan.materialInput });
  return { input, via, protocol, format: input.format, provider: input.provider ?? input.format, parts, media: task.media, ...plan };
}

type Plan = ReturnType<typeof prepare>;

function jsonBytes(value: unknown) {
  return Buffer.byteLength(JSON.stringify(value));
}

function identity({ input, format, provider }: Plan) {
  return { format, provider, model: input.model };
}

function summary(plan: Plan) {
  return {
    mode: "check",
    ...identity(plan),
    ...(plan.via && { via: plan.via }),
    media: plan.media,
    questions: Object.keys(plan.input.questions),
    upstreamQuestions: Object.keys(plan.questions).length,
    capability: plan.capability,
    candidates: plan.candidates,
    ...(plan.questionPlan && { questionPlan: plan.questionPlan }),
  };
}

export function inspect(request: unknown) {
  const plan = prepare(request);
  const { parts, protocol } = plan;
  const requestBytes = parts.every(part => typeof part === "string")
    ? jsonBytes(protocol.body(plan, parts.map(protocol.text)))
    : null;
  return { ...summary(plan), requestBytes };
}

async function encode(plan: Plan, signal?: AbortSignal) {
  const { protocol, input, provider } = plan;
  const { state, attachmentBytes } = await encodeInput(plan.parts, protocol, signal);
  const wire: DecisionRequest = {
    provider,
    ...(input.account && { account: input.account }),
    path: protocol.path,
    headers: protocol.headers(input.model),
    body: protocol.body(plan, state),
  };
  return { wire, attachmentBytes };
}

// 和发送共用编码路径，但此入口没有发送回调。
export async function inspectMedia(request: unknown, signal?: AbortSignal) {
  checkActive(signal);
  const plan = prepare(request);
  const { wire, attachmentBytes } = await encode(plan, signal);
  checkActive(signal);
  return { ...summary(plan), attachmentBytes, requestBytes: jsonBytes(wire.body) };
}

// 持久化边界只接收统计字段，题目、材料、账户和通道原始响应留在动作内。
function dimensions(plan: Plan) {
  const questions = Object.values(plan.input.questions);
  return {
    ...identity(plan),
    questionTypes: [...new Set(questions.map(kindOf))],
    mediaTypes: [...new Set(plan.media)],
    questionCount: questions.length,
    upstreamQuestions: Object.keys(plan.questions).length,
    candidates: plan.candidates,
  };
}

type Timing = { prepareMs: number; encodeMs: number; transportMs: number; decodeMs: number | null };
export type Attempt = ReturnType<typeof dimensions> & {
  via: string;
  startedAt: string;
  stage: "transport" | "decode" | "done";
  outcome: "ok" | "refusal" | "failed" | "cancelled";
  usage?: ReturnType<typeof readReply>["usage"];
  timing: Timing;
  elapsedMs: number;
  requestBytes?: number;
  responseBytes?: number;
};

export type Observer = (attempt: Attempt) => Promise<unknown>;

async function reportAttempt(observe: Observer, attempt: () => Attempt) {
  try {
    await observe(attempt());
  } catch {
    // 已发送的请求不能因观测失败重放，也不把观察方的错误原文写入诊断。
    console.error("System One：本次统计未确认，请检查观察动作或本机统计依赖、路径和权限。");
  }
}

type Send = (wire: DecisionRequest) => Promise<unknown>;
type Channel = { via: string; send: Send };

function explicitChannel(via: Plan["via"], send: Send): Channel {
  if (!via) throw new Error("System One：执行时必须指定 via 发送动作");
  return { via, send };
}

export default async function decide(
  request: unknown,
  transport: Send | { resolveChannel(): Promise<Channel> },
  signal?: AbortSignal,
  observe?: Observer,
) {
  const startedAt = new Date().toISOString();
  const start = performance.now();
  checkActive(signal);
  const plan = prepare(request);
  const channel = typeof transport === "function" ? explicitChannel(plan.via, transport) : transport;
  const prepared = performance.now();
  const { wire } = await encode(plan, signal);
  const requestBytes = plan.input.details ? jsonBytes(wire.body) : undefined;
  checkActive(signal);
  const encoded = performance.now();
  // 默认通道的设置请求也可能执行动作，须等业务与附件检查全部通过。
  const { via, send } = "resolveChannel" in channel ? await channel.resolveChannel() : channel;
  checkActive(signal);
  const sending = performance.now();
  let stage: Attempt["stage"] = "transport";
  let usage: Attempt["usage"];
  let responseBytes: number | undefined;
  let outcome: Attempt["outcome"] = "failed";
  const timing: Timing = {
    prepareMs: prepared - start + (sending - encoded),
    encodeMs: encoded - prepared,
    transportMs: 0,
    decodeMs: null,
  };
  let receivedAt: number | undefined;
  try {
    const raw = await send(wire);
    checkActive(signal);
    receivedAt = performance.now();
    stage = "decode";
    timing.transportMs = receivedAt - sending;
    if (plan.input.details) responseBytes = jsonBytes(raw);
    const { answers: rawAnswers, ...reply } = readReply(plan.format, raw);
    usage = reply.usage;
    const answers = plan.decodeAnswers(rawAnswers);
    outcome = Object.values(answers).some(item => item.type === "refusal") ? "refusal" : "ok";
    const end = performance.now();
    timing.decodeMs = end - receivedAt;
    stage = "done";
    return {
      ...identity(plan),
      via,
      ...reply,
      answers,
      elapsedMs: Math.round(end - start),
      ...(plan.input.details && { timing, requestBytes, responseBytes }),
    };
  } finally {
    if (stage !== "done") {
      const end = performance.now();
      if (receivedAt === undefined) timing.transportMs = end - sending;
      else timing.decodeMs = end - receivedAt;
      if (signal?.aborted) outcome = "cancelled";
    }
    if (observe) {
      // 观察方不持有返回给调用方的用量或耗时对象。
      await reportAttempt(observe, () => ({
        ...dimensions(plan), via, startedAt, stage, outcome, timing: { ...timing },
        ...(usage && { usage: { ...usage } }),
        ...(requestBytes !== undefined && { requestBytes }),
        ...(responseBytes !== undefined && { responseBytes }),
        elapsedMs: timing.prepareMs + timing.encodeMs + timing.transportMs + (timing.decodeMs ?? 0),
      }));
    }
  }
}
