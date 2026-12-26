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
