import { createSettings } from "@just-run/settings";
import * as v from "valibot";
import { queryStatus, requestLocal, timedSignal, type ActionContext } from "./gateway.ts";
import { magpiePaths } from "./settings.ts";

const catalog = v.object({
  data: v.array(v.object({ id: v.pipe(v.string(), v.nonEmpty()) })),
});

export function magpieSettings() {
  return magpiePaths(createSettings);
}

export function status(_input?: unknown, context?: ActionContext) {
  return queryStatus(timedSignal(context?.signal), magpieSettings());
}

export async function models(_input?: unknown, context?: ActionContext) {
  const signal = timedSignal(context?.signal);
  const { port } = await queryStatus(signal, magpieSettings());
  const result = v.safeParse(catalog, await requestLocal(port, "/v1/models", signal));
  if (!result.success) {
    throw new Error("Magpie：模型目录响应格式错误");
  }
  return { port, models: result.output.data };
}
