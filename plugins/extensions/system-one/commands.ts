import { Ajv } from "ajv";
import { bindSettingsCallback } from "@just-run/settings";
import { readDocument, readSingleInput, type CommandContext, type FileInput } from "./file-command.ts";
import { systemOneSettings, type SystemOneSettings } from "./settings.ts";
import declaration from "./settings.json" with { type: "json" };
import { observer } from "./metrics.ts";
import modelQuery from "./resources/schemas/models.schema.json" with { type: "json" };
import decisionResult from "./resources/schemas/result.schema.json" with { type: "json" };
import transportInput from "./resources/schemas/transport.schema.json" with { type: "json" };
import transportResult from "./resources/schemas/transport-result.schema.json" with { type: "json" };
import decide, { inspectMedia } from "./src/action.ts";
import { match } from "./src/match.ts";
import { queryModels } from "./src/models.ts";

const resultVia = new RegExp(decisionResult.properties.via.pattern);

// 只有单次命令从受信设置选择默认回调；JR 动作沿用宿主绑定的槽位。
async function defaultCallback(settings: SystemOneSettings, field: "via" | "refresh", signal: AbortSignal) {
  signal.throwIfAborted();
  const values = await settings.read(field);
  signal.throwIfAborted();
  const from = values[field];
  if (typeof from !== "string") throw new Error("System One：请在受信设置中配置 " + field + " 绑定");
  const callback = bindSettingsCallback({ plugin: declaration.id, field, from }, field === "via" ? {
    schema: transportInput,
    resultSchema: transportResult,
  } : { schema: { type: "object", additionalProperties: false } });
  if (field === "via" && !resultVia.test("$" + callback.name)) {
    throw new Error("System One：via 动作名不能包含空白或 $");
  }
  return callback;
}

type Catalog = Parameters<typeof queryModels>[0] & { refresh?: boolean };
const ajv = new Ajv({ ownProperties: true });
const validateQuery = ajv.compile<Catalog>({
  ...modelQuery,
  properties: { ...modelQuery.properties, refresh: { type: "boolean" } },
});

export async function listModels(args: unknown, { signal }: Pick<CommandContext, "signal">) {
  signal.throwIfAborted();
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
  signal.throwIfAborted();
  if (!refresh) return catalog;
  const callback = await defaultCallback(settings, "refresh", signal);
  return { ...catalog, refresh: await callback.call({}, signal) };
}

export async function matchFile(input: FileInput, ctx: CommandContext) {
  return match(await readDocument(input, ctx));
}

export async function checkMediaFile(input: FileInput, ctx: CommandContext) {
  return inspectMedia(await readSingleInput(input, ctx), ctx.signal);
}

export async function runFile(input: FileInput, ctx: CommandContext) {
  const request = await readSingleInput(input, ctx);
  const settings = systemOneSettings();
  return decide(request, {
    async resolveChannel() {
      const callback = await defaultCallback(settings, "via", ctx.signal);
      return { via: "$" + callback.name, send: wire => callback.call(wire, ctx.signal) };
    },
  }, ctx.signal, observer(settings), settings);
}
