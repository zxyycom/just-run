import { materials } from "./materials.ts";
import { protocols } from "./protocols.ts";
import { prepareQuestions, prepareTask } from "./questions.ts";
import { readRequest } from "./request.ts";

export function prepare(request: unknown) {
  const input = readRequest(request);
  const via = input.via && Object.keys(input.via)[0];
  const task = prepareTask(input);
  const protocol = protocols[input.format];
  const plan = prepareQuestions(input, task, protocol.predicate);
  const parts = plan.materialInput === input.input ? task.parts : materials({ input: plan.materialInput });
  return { input, via, protocol, format: input.format, provider: input.provider ?? input.format, parts, media: task.media, ...plan };
}

export type Plan = ReturnType<typeof prepare>;

// 两种协议都原样取展开后的文字；原生提取的单段输入也只算一次。
export function textBytes({ parts, questions, values }: Plan) {
  let total = 0;
  for (const part of parts) {
    if (typeof part === "string") total += Buffer.byteLength(part);
  }
  for (const { instructions, criteria } of Object.values(questions)) {
    total += Buffer.byteLength(instructions);
    // 提取、估计和预测的 criteria 是单位、步长等参数，不是候选说明。
    if (values || !criteria) continue;
    for (const option of Array.isArray(criteria) ? criteria : Object.values(criteria)) {
      if (typeof option === "string") total += Buffer.byteLength(option);
    }
  }
  return total;
}

export function jsonBytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value));
}

export function identity({ input, format, provider }: Plan) {
  return { format, provider, model: input.model };
}

export function summary(plan: Plan) {
  return {
    mode: "check" as const,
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
