import { bindSettingsCallback, createSettings } from "@just-run/settings";
import declaration from "./settings.json" with { type: "json" };
import decisionResult from "./resources/schemas/result.schema.json" with { type: "json" };
import transportInput from "./resources/schemas/transport.schema.json" with { type: "json" };
import transportResult from "./resources/schemas/transport-result.schema.json" with { type: "json" };

type Field = keyof typeof declaration.fields;
type StaticField = Exclude<Field, "via" | "refresh">;
const resultVia = new RegExp(decisionResult.properties.via.pattern);

// 同步调用只读取自身所需字段，不等待或启动动态回调来源。
export function systemOneSettings<T extends StaticField>(fields: T[]) {
  return createSettings(declaration).resolveSync(fields).values as Partial<Record<T, string>>;
}

export async function defaultCallback(field: "via" | "refresh", signal: AbortSignal) {
  signal.throwIfAborted();
  const { values } = await createSettings(declaration).resolve(field);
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

export function settingLabel(field: StaticField) {
  return field + " 或 " + declaration.env[field];
}
