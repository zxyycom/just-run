import { dirname } from "node:path";
import { object, type Json } from "../../src/model.ts";
import { packageName } from "../../src/package-name.ts";
import { readData } from "../dsl/data.ts";
import { compileSettings } from "../settings/contract.ts";

// 只传声明及其定位依据，不把项目的私有动作或依赖表带到公开描述。
export type SettingsSource = { file?: string; version: string; value: Json };

export function settingsId(value: Json) {
  return packageName(object(value) ? value.id : undefined, "settings.id");
}

// 发现和交付共用同一读取边界。独立制品只有内联声明，不能借目录中的同名文件补齐。
export function inlineSettingsDeclaration({ file, value }: SettingsSource): Record<string, Json> {
  if (!object(value) || (value.fields === undefined) === (value.schema === undefined)) {
    throw new Error("settings：需要声明 fields 或 schema，不能并用");
  }
  settingsId(value);
  if (typeof value.schema !== "string") return value;
  if (!file) throw new Error("settings.schema：制品须内联完整声明，请重新构建");
  try {
    const schema = readData(dirname(file), value.schema);
    if (object(schema)) return { ...value, schema };
  } catch {
    // 文件名和解析器的原文片段都不是安全诊断。
  }
  throw new Error("settings.schema：请检查提供方项目内的 JSON 或 YAML 对象文件");
}

// 交付的是原声明而非单层投影。外置内容内联后也须通过与运行时相同的声明校验。
export function readSettingsDeclaration(source: SettingsSource) {
  const declaration = inlineSettingsDeclaration(source);
  compileSettings(declaration);
  return declaration;
}
