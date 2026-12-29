import { lstatSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { digest } from "@just-run/contracts/json";
import type { SettingsSource } from "@just-run/contracts";
import { object, type Json } from "@just-run/contracts/values";
import { packageName } from "@just-run/sources/package-name";
import { readData } from "@just-run/dsl/data";
import { parseJson } from "@just-run/dsl/document";
import { validateSettingsDeclaration } from "@just-run/settings/schema";

export type { SettingsSource };

export function settingsProviderKey(canonicalManifest: string) {
  return digest(canonicalManifest);
}

export function identifySettings(source: SettingsSource) {
  const { value, file } = source;
  if (!object(value)) throw new Error("settings：需要声明对象");
  let id: unknown = value.id;
  if (id === undefined && file) {
    // 包根可以是安装链接，但同目录的包清单本身必须是普通文件。
    const path = join(dirname(file), "package.json");
    try {
      if (lstatSync(path).isFile()) {
        const pkg = parseJson(readFileSync(path, "utf8"));
        if (object(pkg)) id = pkg.name;
      }
    } catch {
      throw new Error("settings.id：无法从提供方的 package.json 读取包名");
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
  validateSettingsDeclaration(declaration);
  return declaration;
}
