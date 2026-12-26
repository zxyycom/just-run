import { matchingRoutes } from "./models.ts";
import { protocols } from "./protocols.ts";
import { prepareQuestions, prepareTask, type Request } from "./questions.ts";
import { readMatch, RouteMismatch } from "./request.ts";

type Route = Pick<Request, "model" | "format"> & { contextTokens: number | null };

function candidate(request: ReturnType<typeof readMatch>, route: Route, task: ReturnType<typeof prepareTask>) {
  const { model, format } = route;
  const plan = prepareQuestions(
    { model, format, input: request.input, questions: request.questions, details: true }, task, protocols[format].predicate,
  );
  const converted = Object.entries(plan.questionPlan ?? {}).filter(([, step]) => step.method !== "native");
  const native = converted.length === 0;
  return {
    ...route,
    provider: request.provider ?? route.format,
    current: request.model === route.model && request.format === route.format,
    native,
    upstreamQuestions: Object.keys(plan.questions).length,
    conversions: Object.fromEntries(converted),
    ...(request.details && { questionPlan: plan.questionPlan }),
  };
}

export async function match(data: unknown) {
  const request = readMatch(data);
  const task = prepareTask(request);
  const { format, context, native } = request.filter ?? {};
  const matches: ReturnType<typeof candidate>[] = [];
  const excluded: (Route & { reason: string })[] = [];
  for await (const route of matchingRoutes({ format, context })) {
    try {
      const row = candidate(request, route, task);
      if (native === undefined || row.native === native) matches.push(row);
      else excluded.push({ ...route, reason: "整份请求不符合 filter.native" });
    } catch (error) {
      if (!(error instanceof RouteMismatch)) throw error;
      excluded.push({ ...route, reason: error.message });
    }
  }
  return {
    scope: "本地适配能力；仅按 filter.context 检查窗口下限。未读取附件、核验账户或调用模型。",
    matches,
    ...(!matches.length && !excluded.length && { reason: "本地目录没有满足 filter.format 和 filter.context 的路线" }),
    ...(request.details || !matches.length ? { excluded } : {}),
  };
}
