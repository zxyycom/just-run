import { Ajv } from "ajv";
import { defaultCallback, systemOneSettings } from "./settings.ts";
import { observer } from "./metrics.ts";
import modelQuery from "./resources/schemas/models.schema.json" with { type: "json" };
import decide, { inspectMedia, type Attempt, type DecisionRequest } from "./src/action.ts";
import { inspect } from "./src/inspect.ts";
import { queryModels } from "./src/models.ts";

// 仅使用 JR 公开的动作上下文。槽位与回调必须原样交回宿主。
type Context = {
  get(slot: object): Promise<unknown>;
  call(slot: object, input: DecisionRequest | Attempt): Promise<unknown>;
  signal: AbortSignal;
};

type Catalog = Parameters<typeof queryModels>[0] & { refresh?: boolean };
const ajv = new Ajv({ ownProperties: true });
const validateQuery = ajv.compile<Catalog>({
  ...modelQuery,
  properties: { ...modelQuery.properties, refresh: { type: "boolean" } },
});

export async function listModels(args: unknown, { signal }: Pick<Context, "signal">) {
  if (!validateQuery(args)) {
    const issue = validateQuery.errors?.[0];
    if (issue?.keyword === "enum") {
      throw new Error("System One：--" + issue.instancePath.slice(1) + " 可选值：" + issue.params.allowedValues.join("、"));
    }
    throw new Error("System One：模型查询参数无效，请核对 models --help");
  }
  const { refresh, ...query } = args;
  const settings = systemOneSettings();
  const catalog = await queryModels(query, settings);
  if (!refresh) return catalog;
  const callback = await defaultCallback(settings, "refresh", signal);
  return { ...catalog, refresh: await callback.call({}, signal) };
}

type Invocation = { input: unknown; via?: object; onAttempt?: object };

// JR 校验求值后的材料；额外限制只读动作不能返回附件或整组材料。
async function resolveInput(request: Invocation, ctx: Context) {
  async function read(part: unknown) {
    if (!part || typeof part !== "object" || "file" in part) return part;
    const value = await ctx.get(part);
    if (typeof value !== "string") throw new Error("System One：上游动作须返回非空白文字");
    return value;
  }
  const { input } = request;
  const resolved = Array.isArray(input) ? await Promise.all(input.map(read)) : await read(input);
  return { ...request, input: resolved };
}

export async function check(request: Invocation, ctx: Context) {
  return inspect(await resolveInput(request, ctx));
}

export async function checkMedia(request: Invocation, ctx: Context) {
  return inspectMedia(await resolveInput(request, ctx), ctx.signal);
}

export async function run(request: Invocation & { via: object }, ctx: Context) {
  const resolved = await resolveInput(request, ctx);
  const { via, onAttempt } = request;
  const settings = systemOneSettings();
  const observe = observer(settings, onAttempt && (attempt => ctx.call(onAttempt, attempt)));
  return decide(resolved, wire => ctx.call(via, wire), ctx.signal, observe, settings);
}
