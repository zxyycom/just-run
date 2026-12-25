import { dirname } from "node:path";
import { digest } from "../../packages/runtime/core/bindings.ts";
import { object, type Json } from "../../packages/runtime/core/model.ts";
import { packageName } from "../pnpm/package-name.ts";
import { readData } from "../dsl/data.ts";
import { compileSettings } from "../settings/contract.ts";

// 只传声明及其定位依据，不把项目的私有动作或依赖表带到公开描述。
export type SettingsSource = { version: string; value: Json } & (
  { file: string; provider?: never }
  // 制品的来源键只作比较，不是文件地址。
  | { file?: never; provider?: string }
);

export function settingsProviderKey(canonicalManifest: string) {
  return digest(canonicalManifest);
}

export function identifySettings(source: SettingsSource) {
  const { value, file } = source;
  if (!object(value)) throw new Error("settings：需要声明对象");
  let id: unknown = value.id;
  if (id === undefined && file) {
    try {
      const pkg = readData(dirname(file), "package.json");
      if (object(pkg)) id = pkg.name;
    } catch {
      // 缺失或无效的 package.json 不能提供可靠身份。
    }
  }
  return { ...source, value: { ...value, id: packageName(id, "settings.id") } };
}

// 发现和交付共用同一读取边界。独立制品只有内联声明，不能借目录中的同名文件补齐。
export function inlineSettingsDeclaration(source: SettingsSource): Record<string, Json> {
  const { file, value } = source;
  if (!object(value) || (value.fields === undefined) === (value.schema === undefined)) {
    throw new Error("settings：需要声明 fields 或 schema，不能并用");
  }
  const { value: declaration } = identifySettings(source);
  if (typeof value.schema !== "string") return declaration;
  if (!file) throw new Error("settings.schema：制品须内联完整声明，请重新构建");
  try {
    const schema = readData(dirname(file), value.schema);
    if (object(schema)) return { ...declaration, schema };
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
