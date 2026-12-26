import { bindSettingsCallback, createSettings } from "@just-run/settings";
import declaration from "./settings.json" with { type: "json" };
import decisionResult from "./resources/schemas/result.schema.json" with { type: "json" };
import transportInput from "./resources/schemas/transport.schema.json" with { type: "json" };
import transportResult from "./resources/schemas/transport-result.schema.json" with { type: "json" };

type Field = keyof typeof declaration.fields;
type HostField = keyof typeof declaration.env;
const resultVia = new RegExp(decisionResult.properties.via.pattern);

// 同一次操作分步选字段，复用同一份 first 请求已成功取得的值。
export function systemOneSettings() {
  const settings = createSettings(declaration);
  return {
    async read<T extends Field>(...fields: T[]) {
      const { values } = await settings.resolve(fields);
      return values as Partial<Record<T, string>>;
    },
  };
}

export type SystemOneSettings = ReturnType<typeof systemOneSettings>;

export async function defaultCallback(field: "via" | "refresh", signal: AbortSignal) {
  signal.throwIfAborted();
  const values = await systemOneSettings().read(field);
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

export function settingLabel(field: HostField) {
  return field + " 或 " + declaration.env[field];
}
