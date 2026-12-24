import { createSettings } from "@just-run/settings";
import declaration from "./settings.json" with { type: "json" };

// 每次调用都按当前环境取值。字段类型由同一份 Settings 声明校验。
export function systemOneSettings() {
  return createSettings(declaration).resolveSync().values as Partial<Record<keyof typeof declaration.fields, string>>;
}

export function settingLabel(field: keyof typeof declaration.fields) {
  return field + " 或 " + declaration.env[field];
}
