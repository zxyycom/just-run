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
  let settings: ReturnType<typeof createSettings> | undefined;
  return {
    async read<T extends Field>(...fields: T[]) {
      settings ??= createSettings(declaration);
      const { values } = await settings.resolve(fields).catch(() => {
        // 全局取值动作的异常可能包含私有配置，不能直接交给命令或动作调用方。
        throw new Error("System One：无法读取设置 " + fields.join("、") + "，请检查受信设置、环境变量和全局取值动作");
      });
      return values as Partial<Record<T, string>>;
    },
  };
}

export type SystemOneSettings = ReturnType<typeof systemOneSettings>;

export async function defaultCallback(settings: SystemOneSettings, field: "via" | "refresh", signal: AbortSignal) {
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

export function settingLabel(field: HostField) {
  return field + " 或 " + declaration.env[field];
}
