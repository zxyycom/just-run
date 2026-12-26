import { createSettings } from "@just-run/settings";
import declaration from "./settings.json" with { type: "json" };
import decisionResult from "./resources/schemas/result.schema.json" with { type: "json" };
import transportInput from "./resources/schemas/transport.schema.json" with { type: "json" };
import transportResult from "./resources/schemas/transport-result.schema.json" with { type: "json" };

type Field = keyof typeof declaration.fields;
type StaticField = Exclude<Field, "via" | "refresh">;
const resultVia = new RegExp(decisionResult.properties.via.pattern);

// 同一次业务操作可以分步选取静态字段，复用声明的编译结果。
export function systemOneSettings() {
  const settings = createSettings(declaration);
  return {
    read<T extends StaticField>(...fields: T[]) {
      return settings.resolveSync(fields).values as Partial<Record<T, string>>;
    },
  };
}

export async function defaultCallback(field: "via" | "refresh", signal: AbortSignal) {
  signal.throwIfAborted();
  const { bindSettingsCallback, createSettings: withRequests } = await import("@just-run/settings-requests");
  signal.throwIfAborted();
  const { values } = await withRequests(declaration).resolve(field);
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
